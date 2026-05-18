USE mamaticket_db;

ALTER TABLE payments
    MODIFY payment_status ENUM('pending', 'paid', 'success', 'failed', 'refunded') NOT NULL DEFAULT 'pending';

UPDATE payments SET payment_status = 'paid' WHERE payment_status = 'success';

ALTER TABLE payments
    MODIFY payment_status ENUM('pending', 'paid', 'failed', 'refunded') NOT NULL DEFAULT 'pending';

ALTER TABLE payments
    MODIFY paid_at TIMESTAMP NULL DEFAULT NULL;

ALTER TABLE bookings
    MODIFY booking_status ENUM('pending', 'confirmed', 'paid', 'cancelled', 'expired', 'waiting') NOT NULL DEFAULT 'pending';

ALTER TABLE reservations
    MODIFY reservation_status ENUM('pending', 'paid', 'cancelled', 'expired', 'waiting') NOT NULL DEFAULT 'pending';

ALTER TABLE passengers
    MODIFY seat_number INT NULL;

CREATE TABLE IF NOT EXISTS waiting_list (
    waiting_id INT AUTO_INCREMENT PRIMARY KEY,
    booking_id INT NOT NULL UNIQUE,
    schedule_id INT NOT NULL,
    seat_class_id INT NOT NULL,
    queue_position INT NOT NULL,
    waiting_list_status ENUM('waiting', 'promoted', 'cancelled') NOT NULL DEFAULT 'waiting',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    promoted_at DATETIME NULL,
    CONSTRAINT fk_waiting_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE,
    CONSTRAINT fk_waiting_schedule FOREIGN KEY (schedule_id) REFERENCES schedules(schedule_id),
    CONSTRAINT fk_waiting_class FOREIGN KEY (seat_class_id) REFERENCES seat_classes(seat_class_id),
    UNIQUE KEY unique_waiting_queue (schedule_id, seat_class_id, queue_position)
);

UPDATE seat_inventory
SET available_seats = 1
WHERE schedule_id = 1 AND seat_class_id = 2;

UPDATE seat_inventory
SET available_seats = 0
WHERE schedule_id = 3 AND seat_class_id = 2;

INSERT INTO bookings (user_id, schedule_id, seat_class_id, pnr, journey_date, total_fare, booking_status)
SELECT 2, 3, 2, 'MTPEND0001', s.journey_date, ROUND(r.distance_km * sc.fare_per_km) + 25, 'pending'
FROM schedules s
JOIN routes r ON r.route_id = s.route_id
JOIN seat_classes sc ON sc.seat_class_id = 2
WHERE s.schedule_id = 3
  AND NOT EXISTS (SELECT 1 FROM bookings WHERE pnr = 'MTPEND0001');

INSERT INTO passengers (booking_id, schedule_id, seat_class_id, full_name, age, gender, seat_number)
SELECT b.booking_id, b.schedule_id, b.seat_class_id, 'Unpaid Demo Passenger', 28, 'Male',
       COALESCE((SELECT MAX(p.seat_number) FROM passengers p WHERE p.schedule_id = b.schedule_id AND p.seat_class_id = b.seat_class_id), 0) + 1
FROM bookings b
WHERE b.pnr = 'MTPEND0001'
  AND NOT EXISTS (SELECT 1 FROM passengers p WHERE p.booking_id = b.booking_id);

INSERT INTO reservations (booking_id, reservation_status, expires_at)
SELECT b.booking_id, 'pending', DATE_ADD(NOW(), INTERVAL 2 MINUTE)
FROM bookings b
WHERE b.pnr = 'MTPEND0001'
  AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.booking_id = b.booking_id);

INSERT INTO payments (booking_id, amount, payment_method, payment_status, transaction_id)
SELECT b.booking_id, b.total_fare, 'bKash', 'pending', CONCAT('PENDING-', b.pnr)
FROM bookings b
WHERE b.pnr = 'MTPEND0001'
  AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.booking_id);

INSERT INTO bookings (user_id, schedule_id, seat_class_id, pnr, journey_date, total_fare, booking_status)
SELECT 2, 3, 2, 'MTWAIT0001', s.journey_date, ROUND(r.distance_km * sc.fare_per_km) + 25, 'waiting'
FROM schedules s
JOIN routes r ON r.route_id = s.route_id
JOIN seat_classes sc ON sc.seat_class_id = 2
WHERE s.schedule_id = 3
  AND NOT EXISTS (SELECT 1 FROM bookings WHERE pnr = 'MTWAIT0001');

INSERT INTO passengers (booking_id, schedule_id, seat_class_id, full_name, age, gender, seat_number)
SELECT b.booking_id, b.schedule_id, b.seat_class_id, 'Waiting Demo Passenger', 22, 'Other', NULL
FROM bookings b
WHERE b.pnr = 'MTWAIT0001'
  AND NOT EXISTS (SELECT 1 FROM passengers p WHERE p.booking_id = b.booking_id);

INSERT INTO reservations (booking_id, reservation_status, expires_at)
SELECT b.booking_id, 'waiting', DATE_ADD(NOW(), INTERVAL 2 MINUTE)
FROM bookings b
WHERE b.pnr = 'MTWAIT0001'
  AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.booking_id = b.booking_id);

INSERT INTO payments (booking_id, amount, payment_method, payment_status, transaction_id)
SELECT b.booking_id, b.total_fare, 'bKash', 'pending', CONCAT('PENDING-', b.pnr)
FROM bookings b
WHERE b.pnr = 'MTWAIT0001'
  AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id = b.booking_id);

INSERT INTO waiting_list (booking_id, schedule_id, seat_class_id, queue_position, waiting_list_status)
SELECT b.booking_id, b.schedule_id, b.seat_class_id, 1, 'waiting'
FROM bookings b
WHERE b.pnr = 'MTWAIT0001'
  AND NOT EXISTS (SELECT 1 FROM waiting_list w WHERE w.booking_id = b.booking_id);
