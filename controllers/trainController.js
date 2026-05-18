const db = require('../config/database');

const routeDistanceSql = `
    SELECT route_id, distance_km
    FROM routes
    WHERE from_station_id = ? AND to_station_id = ?
    LIMIT 1
`;

exports.getStations = async (req, res) => {
    try {
        const [stations] = await db.query(
            'SELECT station_id, station_name, city, division FROM stations ORDER BY station_name'
        );
        res.json(stations);
    } catch (error) {
        res.status(500).json({ message: 'Could not load stations.', error: error.message });
    }
};

exports.getSeatClasses = async (req, res) => {
    try {
        const [classes] = await db.query(
            'SELECT seat_class_id, class_name, fare_per_km FROM seat_classes ORDER BY fare_per_km'
        );
        res.json(classes);
    } catch (error) {
        res.status(500).json({ message: 'Could not load seat classes.', error: error.message });
    }
};

exports.calculateFare = async (req, res) => {
    const { fromStationId, toStationId, seatClassId } = req.query;

    if (!fromStationId || !toStationId || !seatClassId || fromStationId === toStationId) {
        return res.status(400).json({ message: 'Different from/to stations and seat class are required.' });
    }

    try {
        const [routes] = await db.query(routeDistanceSql, [fromStationId, toStationId]);
        if (routes.length === 0) {
            return res.status(404).json({ message: 'No railway route found for these stations.' });
        }

        const [classes] = await db.query(
            'SELECT seat_class_id, class_name, fare_per_km FROM seat_classes WHERE seat_class_id = ?',
            [seatClassId]
        );
        if (classes.length === 0) {
            return res.status(404).json({ message: 'Seat class not found.' });
        }

        const distanceKm = Number(routes[0].distance_km);
        const farePerKm = Number(classes[0].fare_per_km);
        const baseFare = Math.round(distanceKm * farePerKm);
        const serviceCharge = 25;
        const totalFare = baseFare + serviceCharge;

        res.json({
            routeId: routes[0].route_id,
            distanceKm,
            seatClass: classes[0].class_name,
            farePerKm,
            baseFare,
            serviceCharge,
            totalFare
        });
    } catch (error) {
        res.status(500).json({ message: 'Fare calculation failed.', error: error.message });
    }
};

exports.searchTrains = async (req, res) => {
    const { fromStationId, toStationId, journeyDate, seatClassId } = req.query;

    if (!fromStationId || !toStationId || !journeyDate || !seatClassId) {
        return res.status(400).json({ message: 'From, to, date and seat class are required.' });
    }

    try {
        await ensureDemoSchedules(fromStationId, toStationId, journeyDate);
        const rows = await getTrainSearchRows(journeyDate, seatClassId, fromStationId, toStationId);

        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: 'Train search failed.', error: error.message });
    }
};

async function getTrainSearchRows(journeyDate, seatClassId, fromStationId, toStationId) {
    const [rows] = await db.query(
        `SELECT
            s.schedule_id,
            t.train_id,
            t.train_name,
            t.train_code,
            fs.station_name AS from_station,
            ts.station_name AS to_station,
            r.distance_km,
            DATE_FORMAT(s.journey_date, '%Y-%m-%d') AS journey_date,
            TIME_FORMAT(s.departure_time, '%H:%i') AS departure_time,
            TIME_FORMAT(s.arrival_time, '%H:%i') AS arrival_time,
            si.total_seats,
            si.available_seats,
            sc.seat_class_id,
            sc.class_name,
            sc.fare_per_km,
            ROUND(r.distance_km * sc.fare_per_km) + 25 AS fare
         FROM schedules s
         JOIN trains t ON t.train_id = s.train_id
         JOIN routes r ON r.route_id = s.route_id
         JOIN stations fs ON fs.station_id = r.from_station_id
         JOIN stations ts ON ts.station_id = r.to_station_id
         JOIN seat_inventory si ON si.schedule_id = s.schedule_id
         JOIN seat_classes sc ON sc.seat_class_id = si.seat_class_id
         WHERE s.journey_date = ?
           AND sc.seat_class_id = ?
           AND r.from_station_id = ?
           AND r.to_station_id = ?
         ORDER BY s.departure_time`,
        [journeyDate, seatClassId, fromStationId, toStationId]
    );

    return rows;
}

async function ensureDemoSchedules(fromStationId, toStationId, journeyDate) {
    const [routes] = await db.query(
        `SELECT route_id, distance_km
         FROM routes
         WHERE from_station_id = ? AND to_station_id = ?
         LIMIT 1`,
        [fromStationId, toStationId]
    );

    if (routes.length === 0) {
        return;
    }

    const route = routes[0];
    const [existing] = await db.query(
        `SELECT COUNT(*) AS schedule_count
         FROM schedules
         WHERE route_id = ? AND journey_date = ?`,
        [route.route_id, journeyDate]
    );

    const existingScheduleCount = Number(existing[0].schedule_count);
    if (existingScheduleCount >= 2) {
        return;
    }

    const [trains] = await db.query(
        `SELECT train_id
         FROM trains
         WHERE is_active = TRUE
         ORDER BY train_id
         LIMIT 2`
    );
    const [seatClasses] = await db.query('SELECT seat_class_id FROM seat_classes ORDER BY seat_class_id');
    const demoTrips = [
        { trainId: trains[0].train_id, departure: '08:00', arrival: addHours('08:00', route.distance_km) },
        { trainId: trains[1].train_id, departure: '15:30', arrival: addHours('15:30', route.distance_km) }
    ];

    for (let index = existingScheduleCount; index < demoTrips.length; index += 1) {
        const trip = demoTrips[index];
        const [insertResult] = await db.query(
            `INSERT INTO schedules (train_id, route_id, journey_date, departure_time, arrival_time)
             VALUES (?, ?, ?, ?, ?)`,
            [trip.trainId, route.route_id, journeyDate, trip.departure, trip.arrival]
        );

        const availableSeats = index === 0 ? 2 : 1;
        for (const seatClass of seatClasses) {
            await db.query(
                `INSERT INTO seat_inventory (schedule_id, seat_class_id, total_seats, available_seats)
                 VALUES (?, ?, 2, ?)`,
                [insertResult.insertId, seatClass.seat_class_id, availableSeats]
            );
        }
    }
}

function addHours(startTime, distanceKm) {
    const [hour, minute] = startTime.split(':').map(Number);
    const travelHours = Math.max(2, Math.min(9, Math.ceil(distanceKm / 80)));
    const date = new Date(Date.UTC(2026, 0, 1, hour, minute));
    date.setUTCHours(date.getUTCHours() + travelHours);
    return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

exports.getSchedules = async (req, res) => {
    try {
        const [rows] = await db.query(
            `SELECT s.schedule_id, t.train_name, t.train_code, fs.station_name AS from_station,
                    ts.station_name AS to_station, DATE_FORMAT(s.journey_date, '%Y-%m-%d') AS journey_date,
                    TIME_FORMAT(s.departure_time, '%H:%i') AS departure_time,
                    TIME_FORMAT(s.arrival_time, '%H:%i') AS arrival_time,
                    r.distance_km
             FROM schedules s
             JOIN trains t ON t.train_id = s.train_id
             JOIN routes r ON r.route_id = s.route_id
             JOIN stations fs ON fs.station_id = r.from_station_id
             JOIN stations ts ON ts.station_id = r.to_station_id
             ORDER BY s.journey_date, s.departure_time`
        );
        res.json(rows);
    } catch (error) {
        res.status(500).json({ message: 'Could not load schedules.', error: error.message });
    }
};
