const db = require('../config/database');

const RESERVATION_MINUTES = 2;

const buildPnr = () => `MT${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 90 + 10)}`;

const bookingListSql = `
    SELECT b.booking_id, b.pnr, DATE_FORMAT(b.journey_date, '%Y-%m-%d') AS journey_date,
           b.total_fare, b.booking_status,
           u.full_name AS user_name, u.email, u.phone,
           t.train_name, t.train_code, fs.station_name AS from_station, ts.station_name AS to_station,
           sc.class_name, rsv.reservation_id, rsv.reservation_status,
           DATE_FORMAT(rsv.expires_at, '%Y-%m-%d %H:%i:%s') AS expires_at,
           p.payment_method, p.payment_status, p.transaction_id,
           wl.waiting_list_status, wl.queue_position,
           pa.passengers
    FROM bookings b
    JOIN users u ON u.user_id = b.user_id
    JOIN schedules s ON s.schedule_id = b.schedule_id
    JOIN trains t ON t.train_id = s.train_id
    JOIN routes rt ON rt.route_id = s.route_id
    JOIN stations fs ON fs.station_id = rt.from_station_id
    JOIN stations ts ON ts.station_id = rt.to_station_id
    JOIN seat_classes sc ON sc.seat_class_id = b.seat_class_id
    JOIN reservations rsv ON rsv.booking_id = b.booking_id
    LEFT JOIN payments p ON p.booking_id = b.booking_id
    LEFT JOIN waiting_list wl ON wl.booking_id = b.booking_id
    LEFT JOIN (
        SELECT booking_id,
               GROUP_CONCAT(CONCAT(full_name, IF(seat_number IS NULL, ' (Waiting)', CONCAT(' (Seat ', seat_number, ')'))) ORDER BY passenger_id SEPARATOR ', ') AS passengers
        FROM passengers
        GROUP BY booking_id
    ) pa ON pa.booking_id = b.booking_id
`;

exports.reserveSeat = async (req, res) => {
    const { scheduleId, seatClassId, passengers } = req.body;
    const userId = req.user.id;

    if (!scheduleId || !seatClassId || !Array.isArray(passengers) || passengers.length === 0) {
        return res.status(400).json({ message: 'Schedule, seat class and at least one passenger are required.' });
    }

    if (passengers.length > 4) {
        return res.status(400).json({ message: 'Maximum 4 passengers are allowed per booking.' });
    }

    const invalidPassenger = passengers.find((passenger) => {
        const age = Number(passenger.age);
        return !passenger.fullName || !age || age < 1 || age > 120;
    });
    if (invalidPassenger) {
        return res.status(400).json({ message: 'Each passenger needs a valid name and age between 1 and 120.' });
    }

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const [inventory] = await connection.query(
            `SELECT si.available_seats, s.journey_date, r.distance_km, sc.fare_per_km
             FROM seat_inventory si
             JOIN schedules s ON s.schedule_id = si.schedule_id
             JOIN routes r ON r.route_id = s.route_id
             JOIN seat_classes sc ON sc.seat_class_id = si.seat_class_id
             WHERE si.schedule_id = ? AND si.seat_class_id = ?
             FOR UPDATE`,
            [scheduleId, seatClassId]
        );

        if (inventory.length === 0) {
            await connection.rollback();
            return res.status(404).json({ message: 'Schedule or seat class was not found.' });
        }

        const baseFare = Math.round(Number(inventory[0].distance_km) * Number(inventory[0].fare_per_km));
        const totalFare = (baseFare + 25) * passengers.length;
        const pnr = buildPnr();

        const hasSeats = inventory[0].available_seats >= passengers.length;
        const bookingStatus = hasSeats ? 'pending' : 'waiting';
        const reservationStatus = hasSeats ? 'pending' : 'waiting';

        const [bookingResult] = await connection.query(
            `INSERT INTO bookings (user_id, schedule_id, seat_class_id, pnr, journey_date, total_fare, booking_status)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [userId, scheduleId, seatClassId, pnr, inventory[0].journey_date, totalFare, bookingStatus]
        );

        const bookingId = bookingResult.insertId;
        if (hasSeats) {
            await insertPassengersWithSeats(connection, bookingId, scheduleId, seatClassId, passengers);
            await connection.query(
                `UPDATE seat_inventory
                 SET available_seats = available_seats - ?
                 WHERE schedule_id = ? AND seat_class_id = ?`,
                [passengers.length, scheduleId, seatClassId]
            );
        } else {
            await insertWaitingPassengers(connection, bookingId, scheduleId, seatClassId, passengers);
            const [queueRows] = await connection.query(
                `SELECT COALESCE(MAX(queue_position), 0) + 1 AS next_position
                 FROM waiting_list
                 WHERE schedule_id = ? AND seat_class_id = ?`,
                [scheduleId, seatClassId]
            );
            var queuePosition = queueRows[0].next_position;
            await connection.query(
                `INSERT INTO waiting_list (booking_id, schedule_id, seat_class_id, queue_position, waiting_list_status)
                 VALUES (?, ?, ?, ?, 'waiting')`,
                [bookingId, scheduleId, seatClassId, queuePosition]
            );
        }

        await connection.query(
            `INSERT INTO reservations (booking_id, reservation_status, expires_at)
             VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
            [bookingId, reservationStatus, RESERVATION_MINUTES]
        );

        await connection.query(
            `INSERT INTO payments (booking_id, amount, payment_method, payment_status, transaction_id)
             VALUES (?, ?, 'bKash', 'pending', ?)`,
            [bookingId, totalFare, `PENDING-${pnr}`]
        );

        await connection.commit();
        res.status(201).json({
            message: hasSeats
                ? 'Ticket reserved. Complete bKash payment before timeout.'
                : 'No seats are free right now. Your ticket is in the waiting list.',
            bookingId,
            pnr,
            totalFare,
            status: bookingStatus,
            paymentStatus: 'pending',
            queuePosition: hasSeats ? null : queuePosition,
            expiresInSeconds: hasSeats ? RESERVATION_MINUTES * 60 : null
        });
    } catch (error) {
        await connection.rollback();
        res.status(500).json({ message: 'Reservation failed.', error: error.message });
    } finally {
        connection.release();
    }
};

exports.getBookingDetails = async (req, res) => {
    try {
        const ownerClause = req.user.role === 'admin' ? '' : 'AND b.user_id = ?';
        const params = req.user.role === 'admin' ? [req.params.id] : [req.params.id, req.user.id];
        const [rows] = await db.query(
            `${bookingListSql}
             WHERE b.booking_id = ? ${ownerClause}
             LIMIT 1`,
            params
        );

        if (rows.length === 0) {
            return res.status(404).json({ message: 'Booking not found.' });
        }

        const [passengers] = await db.query(
            `SELECT passenger_id, full_name, age, gender, from_station, to_station, seat_number
             FROM passengers
             WHERE booking_id = ?
             ORDER BY passenger_id`,
            [req.params.id]
        );

        res.json({ ...rows[0], passengerList: passengers });
    } catch (error) {
        res.status(500).json({ message: 'Could not load booking details.', error: error.message });
    }
};

exports.makePayment = async (req, res) => {
    const { bookingId, paymentMethod, bkashNumber, otp } = req.body;

    if (!bookingId || paymentMethod !== 'bKash') {
        return res.status(400).json({ message: 'Demo payment only supports bKash.' });
    }
    if (!/^01\d{9}$/.test(String(bkashNumber || ''))) {
        return res.status(400).json({ message: 'Enter a valid 11-digit demo bKash number.' });
    }
    if (String(otp || '').trim().length < 4) {
        return res.status(400).json({ message: 'Enter the demo OTP to confirm payment.' });
    }

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const [rows] = await connection.query(
            `SELECT b.booking_id, b.pnr, b.user_id, b.schedule_id, b.seat_class_id,
                    b.total_fare, b.booking_status,
                    r.reservation_status, r.expires_at, p.payment_status
             FROM bookings b
             JOIN reservations r ON r.booking_id = b.booking_id
             JOIN payments p ON p.booking_id = b.booking_id
             WHERE b.booking_id = ?
             FOR UPDATE`,
            [bookingId]
        );

        if (rows.length === 0 || rows[0].user_id !== req.user.id) {
            await connection.rollback();
            return res.status(404).json({ message: 'Pending reservation not found.' });
        }

        const booking = rows[0];
        if (booking.booking_status === 'waiting' || booking.reservation_status === 'waiting') {
            await connection.rollback();
            return res.status(409).json({ message: 'This booking is still on the waiting list.' });
        }
        if (booking.payment_status === 'paid') {
            await connection.rollback();
            return res.status(409).json({ message: 'This ticket is already paid.' });
        }
        if (booking.reservation_status !== 'pending') {
            await connection.rollback();
            return res.status(409).json({ message: `Reservation is already ${booking.reservation_status}.` });
        }
        if (new Date(booking.expires_at).getTime() < Date.now()) {
            await expireSingleReservation(connection, bookingId);
            await promoteWaitingList(connection, booking);
            await connection.commit();
            return res.status(410).json({ message: 'Reservation expired before payment.' });
        }

        await connection.query(
            `UPDATE payments
             SET payment_method = 'bKash', payment_status = 'paid', transaction_id = ?, paid_at = NOW()
             WHERE booking_id = ?`,
            [`BKASH-${Date.now()}`, bookingId]
        );
        await connection.query(`UPDATE reservations SET reservation_status = 'paid' WHERE booking_id = ?`, [bookingId]);
        await connection.query(`UPDATE bookings SET booking_status = 'confirmed' WHERE booking_id = ?`, [bookingId]);

        await connection.commit();
        res.json({ message: 'bKash payment successful. Ticket confirmed.', pnr: booking.pnr, status: 'confirmed' });
    } catch (error) {
        await connection.rollback();
        res.status(500).json({ message: 'Payment failed.', error: error.message });
    } finally {
        connection.release();
    }
};

exports.getMyTickets = async (req, res) => {
    try {
        const [rows] = await db.query(
            `${bookingListSql}
             WHERE b.user_id = ?
             ORDER BY b.created_at DESC`,
            [req.user.id]
        );
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: 'Could not load tickets.', error: error.message });
    }
};

exports.getPnrStatus = async (req, res) => {
    const pnr = String(req.params.pnr || '')
        .trim()
        .toUpperCase()
        .replace(/^PNR[\s:-]*/i, '')
        .replace(/\s+/g, '');

    if (!pnr) {
        return res.status(400).json({ message: 'Enter a valid PNR number.' });
    }

    try {
        const [rows] = await db.query(
            `${bookingListSql}
             WHERE b.pnr = ?
             LIMIT 1`,
            [pnr]
        );

        if (rows.length === 0) {
            return res.status(404).json({ message: 'PNR was not found.' });
        }

        res.json(rows[0]);
    } catch (error) {
        res.status(500).json({ message: 'PNR lookup failed.', error: error.message });
    }
};

exports.updateBooking = async (req, res) => {
    const { journeyDate, toStationId, seatClassId } = req.body;
    const bookingId = req.params.id;

    if (!journeyDate && !toStationId && !seatClassId) {
        return res.status(400).json({ message: 'Send a new date, destination or seat class to update.' });
    }

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const [rows] = await connection.query(
            `SELECT b.*, s.train_id, rt.from_station_id, rt.to_station_id,
                    TIME_FORMAT(s.departure_time, '%H:%i') AS departure_time,
                    r.reservation_status,
                    (SELECT COUNT(*) FROM passengers ps WHERE ps.booking_id = b.booking_id) AS passenger_count
             FROM bookings b
             JOIN schedules s ON s.schedule_id = b.schedule_id
             JOIN routes rt ON rt.route_id = s.route_id
             JOIN reservations r ON r.booking_id = b.booking_id
             WHERE b.booking_id = ? AND b.user_id = ?
             FOR UPDATE`,
            [bookingId, req.user.id]
        );

        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ message: 'Booking not found.' });
        }

        const booking = rows[0];
        if (booking.booking_status === 'waiting') {
            await connection.rollback();
            return res.status(400).json({ message: 'Waiting-list bookings cannot be updated until promoted.' });
        }
        if (['expired', 'cancelled'].includes(booking.booking_status)) {
            await connection.rollback();
            return res.status(400).json({ message: 'Expired or cancelled bookings cannot be updated.' });
        }
        if (new Date(booking.journey_date).setHours(0, 0, 0, 0) <= new Date().setHours(0, 0, 0, 0)) {
            await connection.rollback();
            return res.status(400).json({ message: 'Bookings can only be updated before the journey date.' });
        }

        const nextDate = journeyDate || booking.journey_date;
        const nextSeatClassId = seatClassId || booking.seat_class_id;
        const nextToStationId = toStationId || booking.to_station_id;

        if (Number(booking.from_station_id) === Number(nextToStationId)) {
            await connection.rollback();
            return res.status(400).json({ message: 'Destination must be different from the origin station.' });
        }

        const nextSchedule = await findOrCreateUpdateSchedule(connection, booking, nextDate, nextToStationId, nextSeatClassId);
        const movedSeatHold = Number(booking.schedule_id) !== Number(nextSchedule.schedule_id)
            || Number(booking.seat_class_id) !== Number(nextSeatClassId);

        if (movedSeatHold) {
            await connection.query(
                `UPDATE seat_inventory SET available_seats = available_seats + ?
                 WHERE schedule_id = ? AND seat_class_id = ?`,
                [booking.passenger_count, booking.schedule_id, booking.seat_class_id]
            );
            await connection.query(
                `UPDATE seat_inventory SET available_seats = available_seats - ?
                 WHERE schedule_id = ? AND seat_class_id = ?`,
                [booking.passenger_count, nextSchedule.schedule_id, nextSeatClassId]
            );
            await reassignPassengerSeats(connection, bookingId, nextSchedule.schedule_id, nextSeatClassId);
        }

        const totalFare = (Math.round(Number(nextSchedule.distance_km) * Number(nextSchedule.fare_per_km)) + 25) * booking.passenger_count;
        await connection.query(
            `UPDATE bookings
             SET schedule_id = ?, seat_class_id = ?, journey_date = ?, total_fare = ?
            WHERE booking_id = ?`,
            [nextSchedule.schedule_id, nextSeatClassId, nextDate, totalFare, bookingId]
        );
        await connection.query(
            `UPDATE payments SET amount = ? WHERE booking_id = ?`,
            [totalFare, bookingId]
        );

        await connection.commit();
        res.json({ message: 'Booking updated successfully.', bookingId, totalFare });
    } catch (error) {
        await connection.rollback();
        res.status(error.statusCode || 500).json({
            message: error.publicMessage || 'Booking update failed.',
            error: error.statusCode ? undefined : error.message
        });
    } finally {
        connection.release();
    }
};

exports.cancelBooking = async (req, res) => {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        const params = req.user.role === 'admin' ? [req.params.id] : [req.params.id, req.user.id];
        const ownerClause = req.user.role === 'admin' ? '' : 'AND b.user_id = ?';
        const [rows] = await connection.query(
            `SELECT b.booking_id, b.schedule_id, b.seat_class_id, r.reservation_status,
                    (SELECT COUNT(*) FROM passengers p WHERE p.booking_id = b.booking_id) AS passenger_count
             FROM bookings b
             JOIN reservations r ON r.booking_id = b.booking_id
             WHERE b.booking_id = ? ${ownerClause}
             FOR UPDATE`,
            params
        );

        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ message: 'Booking not found.' });
        }

        const booking = rows[0];
        if (['pending', 'paid'].includes(booking.reservation_status)) {
            await connection.query(
                `UPDATE seat_inventory SET available_seats = available_seats + ?
                 WHERE schedule_id = ? AND seat_class_id = ?`,
                [booking.passenger_count, booking.schedule_id, booking.seat_class_id]
            );
        }

        await connection.query('DELETE FROM bookings WHERE booking_id = ?', [req.params.id]);
        await promoteWaitingList(connection, booking);
        await connection.commit();
        res.json({ message: 'Booking deleted and seats released.' });
    } catch (error) {
        await connection.rollback();
        res.status(500).json({ message: 'Cancellation failed.', error: error.message });
    } finally {
        connection.release();
    }
};

async function findOrCreateUpdateSchedule(connection, booking, journeyDate, toStationId, seatClassId) {
    const passengerCount = Number(booking.passenger_count) || 1;
    const [routes] = await connection.query(
        `SELECT route_id, distance_km
         FROM routes
         WHERE from_station_id = ? AND to_station_id = ?
         LIMIT 1`,
        [booking.from_station_id, toStationId]
    );

    if (routes.length === 0) {
        throw publicError(404, 'No railway route found for the selected destination.');
    }

    const route = routes[0];
    const [existingSchedules] = await connection.query(
        `SELECT s.schedule_id, r.distance_km, sc.fare_per_km,
                si.available_seats + CASE
                    WHEN s.schedule_id = ? AND si.seat_class_id = ? THEN ?
                    ELSE 0
                END AS effective_available
         FROM schedules s
         JOIN routes r ON r.route_id = s.route_id
         JOIN seat_inventory si ON si.schedule_id = s.schedule_id
         JOIN seat_classes sc ON sc.seat_class_id = si.seat_class_id
         WHERE s.train_id = ?
           AND s.route_id = ?
           AND s.journey_date = ?
           AND si.seat_class_id = ?
         HAVING effective_available >= ?
         ORDER BY CASE WHEN s.schedule_id = ? THEN 0 ELSE 1 END, s.departure_time
         LIMIT 1`,
        [
            booking.schedule_id,
            booking.seat_class_id,
            passengerCount,
            booking.train_id,
            route.route_id,
            journeyDate,
            seatClassId,
            passengerCount,
            booking.schedule_id
        ]
    );

    if (existingSchedules.length) {
        return existingSchedules[0];
    }

    const [seatClasses] = await connection.query('SELECT seat_class_id, fare_per_km FROM seat_classes ORDER BY seat_class_id');
    const selectedClass = seatClasses.find((seatClass) => Number(seatClass.seat_class_id) === Number(seatClassId));
    if (!selectedClass) {
        throw publicError(404, 'Seat class not found.');
    }

    const scheduleId = await createUpdateSchedule(connection, booking, route, journeyDate, seatClasses);
    return {
        schedule_id: scheduleId,
        distance_km: route.distance_km,
        fare_per_km: selectedClass.fare_per_km
    };
}

async function createUpdateSchedule(connection, booking, route, journeyDate, seatClasses) {
    const totalSeats = Math.max(50, Number(booking.passenger_count) || 1);
    const departures = buildDepartureCandidates(booking.departure_time || '08:00');

    for (const departure of departures) {
        try {
            const [insertResult] = await connection.query(
                `INSERT INTO schedules (train_id, route_id, journey_date, departure_time, arrival_time)
                 VALUES (?, ?, ?, ?, ?)`,
                [booking.train_id, route.route_id, journeyDate, departure, addTravelHours(departure, route.distance_km)]
            );

            for (const seatClass of seatClasses) {
                await connection.query(
                    `INSERT INTO seat_inventory (schedule_id, seat_class_id, total_seats, available_seats)
                     VALUES (?, ?, ?, ?)`,
                    [insertResult.insertId, seatClass.seat_class_id, totalSeats, totalSeats]
                );
            }

            return insertResult.insertId;
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
                continue;
            }
            throw error;
        }
    }

    throw publicError(409, 'Could not create a schedule for the selected update.');
}

async function reassignPassengerSeats(connection, bookingId, scheduleId, seatClassId) {
    const stations = await getScheduleStationNames(connection, scheduleId);
    const [seatStart] = await connection.query(
        `SELECT COALESCE(MAX(seat_number), 0) AS max_seat
         FROM passengers
         WHERE schedule_id = ? AND seat_class_id = ? AND booking_id <> ?`,
        [scheduleId, seatClassId, bookingId]
    );
    const [passengers] = await connection.query(
        `SELECT passenger_id
         FROM passengers
         WHERE booking_id = ?
         ORDER BY passenger_id`,
        [bookingId]
    );

    let nextSeat = Number(seatStart[0].max_seat) + 1;
    for (const passenger of passengers) {
        await connection.query(
            `UPDATE passengers
             SET schedule_id = ?, seat_class_id = ?, from_station = ?, to_station = ?, seat_number = ?
             WHERE passenger_id = ?`,
            [scheduleId, seatClassId, stations.fromStation, stations.toStation, nextSeat, passenger.passenger_id]
        );
        nextSeat += 1;
    }
}

function buildDepartureCandidates(baseTime) {
    const cleanBaseTime = normalizeTime(baseTime) || '08:00';
    const offsets = [0];
    for (let minutes = 30; minutes <= 720; minutes += 30) {
        offsets.push(minutes, -minutes);
    }
    return offsets.map((offset) => addMinutesToTime(cleanBaseTime, offset));
}

function normalizeTime(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}`;
}

function addMinutesToTime(startTime, minutesToAdd) {
    const [hour, minute] = startTime.split(':').map(Number);
    const date = new Date(Date.UTC(2026, 0, 1, hour, minute));
    date.setUTCMinutes(date.getUTCMinutes() + minutesToAdd);
    return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

function addTravelHours(startTime, distanceKm) {
    const travelHours = Math.max(2, Math.min(9, Math.ceil(Number(distanceKm) / 80)));
    return addMinutesToTime(startTime, travelHours * 60);
}

function publicError(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.publicMessage = message;
    return error;
}

exports.getAdminDashboard = async (req, res) => {
    try {
        const [[summary]] = await db.query(
            `SELECT
                COUNT(*) AS totalBookings,
                SUM(CASE WHEN p.payment_status = 'paid' THEN b.total_fare ELSE 0 END) AS revenue,
                SUM(CASE WHEN r.reservation_status = 'pending' THEN 1 ELSE 0 END) AS pendingReservations,
                SUM(CASE WHEN p.payment_status = 'paid' THEN 1 ELSE 0 END) AS paidReservations,
                SUM(CASE WHEN b.booking_status = 'waiting' THEN 1 ELSE 0 END) AS waitingBookings
             FROM bookings b
             JOIN reservations r ON r.booking_id = b.booking_id
             LEFT JOIN payments p ON p.booking_id = b.booking_id`
        );
        res.json(summary);
    } catch (error) {
        res.status(500).json({ message: 'Admin dashboard failed.', error: error.message });
    }
};

exports.getAllBookings = async (req, res) => {
    try {
        const [rows] = await db.query(
            `${bookingListSql}
             ORDER BY b.created_at DESC`
        );
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: 'Could not load bookings.', error: error.message });
    }
};

exports.expireReservations = async () => {
    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.query(
            `SELECT b.booking_id, b.schedule_id, b.seat_class_id
             FROM bookings b
             JOIN reservations r ON r.booking_id = b.booking_id
             JOIN payments p ON p.booking_id = b.booking_id
             WHERE r.reservation_status = 'pending'
               AND p.payment_status = 'pending'
               AND r.expires_at < NOW()
             FOR UPDATE`
        );

        for (const row of rows) {
            await expireSingleReservation(connection, row.booking_id);
            await promoteWaitingList(connection, row);
        }

        await connection.commit();
        if (rows.length > 0) {
            console.log(`Expired ${rows.length} unpaid reservation(s).`);
        }
    } catch (error) {
        if (connection) {
            await connection.rollback();
        }
        console.error('Reservation expiry job failed:', error.message);
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

async function insertPassengersWithSeats(connection, bookingId, scheduleId, seatClassId, passengers) {
    const stations = await getScheduleStationNames(connection, scheduleId);
    const [seatStart] = await connection.query(
        `SELECT COALESCE(MAX(seat_number), 0) AS max_seat
         FROM passengers
         WHERE schedule_id = ? AND seat_class_id = ?`,
        [scheduleId, seatClassId]
    );

    let nextSeat = Number(seatStart[0].max_seat) + 1;
    for (const passenger of passengers) {
        await connection.query(
            `INSERT INTO passengers (booking_id, schedule_id, seat_class_id, from_station, to_station, full_name, age, gender, seat_number)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                bookingId,
                scheduleId,
                seatClassId,
                stations.fromStation,
                stations.toStation,
                passenger.fullName,
                passenger.age,
                passenger.gender || 'Other',
                nextSeat
            ]
        );
        nextSeat += 1;
    }
}

async function insertWaitingPassengers(connection, bookingId, scheduleId, seatClassId, passengers) {
    const stations = await getScheduleStationNames(connection, scheduleId);
    for (const passenger of passengers) {
        await connection.query(
            `INSERT INTO passengers (booking_id, schedule_id, seat_class_id, from_station, to_station, full_name, age, gender, seat_number)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
            [
                bookingId,
                scheduleId,
                seatClassId,
                stations.fromStation,
                stations.toStation,
                passenger.fullName,
                passenger.age,
                passenger.gender || 'Other'
            ]
        );
    }
}

async function getScheduleStationNames(connection, scheduleId) {
    const [rows] = await connection.query(
        `SELECT fs.station_name AS from_station, ts.station_name AS to_station
         FROM schedules s
         JOIN routes r ON r.route_id = s.route_id
         JOIN stations fs ON fs.station_id = r.from_station_id
         JOIN stations ts ON ts.station_id = r.to_station_id
         WHERE s.schedule_id = ?
         LIMIT 1`,
        [scheduleId]
    );

    if (rows.length === 0) {
        throw publicError(404, 'Schedule route stations were not found.');
    }

    return {
        fromStation: rows[0].from_station,
        toStation: rows[0].to_station
    };
}

async function expireSingleReservation(connection, bookingId) {
    const [rows] = await connection.query(
        `SELECT b.schedule_id, b.seat_class_id, r.reservation_status,
                (SELECT COUNT(*) FROM passengers p WHERE p.booking_id = b.booking_id) AS passenger_count
         FROM bookings b
         JOIN reservations r ON r.booking_id = b.booking_id
         WHERE b.booking_id = ?
         FOR UPDATE`,
        [bookingId]
    );

    if (rows.length === 0 || rows[0].reservation_status !== 'pending') {
        return;
    }

    await connection.query(
        `UPDATE seat_inventory SET available_seats = available_seats + ?
         WHERE schedule_id = ? AND seat_class_id = ?`,
        [rows[0].passenger_count, rows[0].schedule_id, rows[0].seat_class_id]
    );
    await connection.query(`UPDATE passengers SET seat_number = NULL WHERE booking_id = ?`, [bookingId]);
    await connection.query(`UPDATE reservations SET reservation_status = 'expired' WHERE booking_id = ?`, [bookingId]);
    await connection.query(`UPDATE bookings SET booking_status = 'expired' WHERE booking_id = ?`, [bookingId]);
    await connection.query(`UPDATE payments SET payment_status = 'failed' WHERE booking_id = ? AND payment_status = 'pending'`, [bookingId]);
}

async function promoteWaitingList(connection, sourceBooking) {
    const [inventoryRows] = await connection.query(
        `SELECT available_seats
         FROM seat_inventory
         WHERE schedule_id = ? AND seat_class_id = ?
         FOR UPDATE`,
        [sourceBooking.schedule_id, sourceBooking.seat_class_id]
    );

    if (inventoryRows.length === 0 || inventoryRows[0].available_seats < 1) {
        return;
    }

    const [waitingRows] = await connection.query(
        `SELECT wl.waiting_id, wl.booking_id,
                (SELECT COUNT(*) FROM passengers p WHERE p.booking_id = wl.booking_id) AS passenger_count
         FROM waiting_list wl
         JOIN bookings b ON b.booking_id = wl.booking_id
         WHERE wl.schedule_id = ?
           AND wl.seat_class_id = ?
           AND wl.waiting_list_status = 'waiting'
           AND b.booking_status = 'waiting'
         ORDER BY wl.queue_position
         FOR UPDATE`,
        [sourceBooking.schedule_id, sourceBooking.seat_class_id]
    );

    let availableSeats = Number(inventoryRows[0].available_seats);
    for (const waiting of waitingRows) {
        if (availableSeats < waiting.passenger_count) {
            break;
        }

        const [seatStart] = await connection.query(
            `SELECT COALESCE(MAX(seat_number), 0) AS max_seat
             FROM passengers
             WHERE schedule_id = ? AND seat_class_id = ?`,
            [sourceBooking.schedule_id, sourceBooking.seat_class_id]
        );

        let nextSeat = Number(seatStart[0].max_seat) + 1;
        const [passengers] = await connection.query(
            `SELECT passenger_id FROM passengers WHERE booking_id = ? ORDER BY passenger_id`,
            [waiting.booking_id]
        );
        for (const passenger of passengers) {
            await connection.query(
                `UPDATE passengers SET seat_number = ? WHERE passenger_id = ?`,
                [nextSeat, passenger.passenger_id]
            );
            nextSeat += 1;
        }

        await connection.query(
            `UPDATE seat_inventory
             SET available_seats = available_seats - ?
             WHERE schedule_id = ? AND seat_class_id = ?`,
            [waiting.passenger_count, sourceBooking.schedule_id, sourceBooking.seat_class_id]
        );
        await connection.query(
            `UPDATE bookings SET booking_status = 'pending' WHERE booking_id = ?`,
            [waiting.booking_id]
        );
        await connection.query(
            `UPDATE reservations
             SET reservation_status = 'pending', expires_at = DATE_ADD(NOW(), INTERVAL ? MINUTE)
             WHERE booking_id = ?`,
            [RESERVATION_MINUTES, waiting.booking_id]
        );
        await connection.query(
            `UPDATE waiting_list
             SET waiting_list_status = 'promoted', promoted_at = NOW()
             WHERE waiting_id = ?`,
            [waiting.waiting_id]
        );

        availableSeats -= waiting.passenger_count;
    }
}
