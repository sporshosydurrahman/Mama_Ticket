CREATE DATABASE IF NOT EXISTS mamaticket_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE mamaticket_db;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS booking_audit;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS reservations;
DROP TABLE IF EXISTS passengers;
DROP TABLE IF EXISTS bookings;
DROP TABLE IF EXISTS seat_inventory;
DROP TABLE IF EXISTS schedules;
DROP TABLE IF EXISTS routes;
DROP TABLE IF EXISTS trains;
DROP TABLE IF EXISTS seat_classes;
DROP TABLE IF EXISTS stations;
DROP TABLE IF EXISTS users;
SET FOREIGN_KEY_CHECKS = 1;

CREATE TABLE users (
    user_id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(120) NOT NULL UNIQUE,
    phone VARCHAR(20) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('passenger', 'admin') NOT NULL DEFAULT 'passenger',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE stations (
    station_id INT AUTO_INCREMENT PRIMARY KEY,
    station_name VARCHAR(100) NOT NULL UNIQUE,
    city VARCHAR(80) NOT NULL,
    division VARCHAR(80) NOT NULL,
    distance_from_dhaka_km INT NOT NULL CHECK (distance_from_dhaka_km >= 0)
);

CREATE TABLE seat_classes (
    seat_class_id INT AUTO_INCREMENT PRIMARY KEY,
    class_name VARCHAR(40) NOT NULL UNIQUE,
    fare_per_km DECIMAL(8,2) NOT NULL CHECK (fare_per_km > 0)
);

CREATE TABLE trains (
    train_id INT AUTO_INCREMENT PRIMARY KEY,
    train_name VARCHAR(120) NOT NULL,
    train_code VARCHAR(20) NOT NULL UNIQUE,
    train_type VARCHAR(40) NOT NULL DEFAULT 'Intercity',
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE routes (
    route_id INT AUTO_INCREMENT PRIMARY KEY,
    from_station_id INT NOT NULL,
    to_station_id INT NOT NULL,
    distance_km INT NOT NULL CHECK (distance_km > 0),
    UNIQUE KEY unique_route (from_station_id, to_station_id),
    CONSTRAINT fk_routes_from_station FOREIGN KEY (from_station_id) REFERENCES stations(station_id),
    CONSTRAINT fk_routes_to_station FOREIGN KEY (to_station_id) REFERENCES stations(station_id),
    CONSTRAINT chk_different_stations CHECK (from_station_id <> to_station_id)
);

CREATE TABLE schedules (
    schedule_id INT AUTO_INCREMENT PRIMARY KEY,
    train_id INT NOT NULL,
    route_id INT NOT NULL,
    journey_date DATE NOT NULL,
    departure_time TIME NOT NULL,
    arrival_time TIME NOT NULL,
    CONSTRAINT fk_schedules_train FOREIGN KEY (train_id) REFERENCES trains(train_id),
    CONSTRAINT fk_schedules_route FOREIGN KEY (route_id) REFERENCES routes(route_id),
    UNIQUE KEY unique_train_trip (train_id, route_id, journey_date, departure_time)
);

CREATE TABLE seat_inventory (
    inventory_id INT AUTO_INCREMENT PRIMARY KEY,
    schedule_id INT NOT NULL,
    seat_class_id INT NOT NULL,
    total_seats INT NOT NULL CHECK (total_seats > 0),
    available_seats INT NOT NULL CHECK (available_seats >= 0),
    CONSTRAINT fk_inventory_schedule FOREIGN KEY (schedule_id) REFERENCES schedules(schedule_id) ON DELETE CASCADE,
    CONSTRAINT fk_inventory_class FOREIGN KEY (seat_class_id) REFERENCES seat_classes(seat_class_id),
    UNIQUE KEY unique_schedule_class (schedule_id, seat_class_id)
);

CREATE TABLE bookings (
    booking_id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    schedule_id INT NOT NULL,
    seat_class_id INT NOT NULL,
    pnr VARCHAR(20) NOT NULL UNIQUE,
    journey_date DATE NOT NULL,
    total_fare DECIMAL(10,2) NOT NULL,
    booking_status ENUM('pending', 'confirmed', 'paid', 'cancelled', 'expired', 'waiting') NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_bookings_user FOREIGN KEY (user_id) REFERENCES users(user_id),
    CONSTRAINT fk_bookings_schedule FOREIGN KEY (schedule_id) REFERENCES schedules(schedule_id),
    CONSTRAINT fk_bookings_class FOREIGN KEY (seat_class_id) REFERENCES seat_classes(seat_class_id)
);

CREATE TABLE passengers (
    passenger_id INT AUTO_INCREMENT PRIMARY KEY,
    booking_id INT NOT NULL,
    schedule_id INT NOT NULL,
    seat_class_id INT NOT NULL,
    from_station VARCHAR(100) NOT NULL,
    to_station VARCHAR(100) NOT NULL,
    full_name VARCHAR(100) NOT NULL,
    age INT NOT NULL CHECK (age BETWEEN 1 AND 120),
    gender ENUM('Male', 'Female', 'Other') NOT NULL DEFAULT 'Other',
    seat_number INT NULL,
    CONSTRAINT fk_passengers_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE,
    CONSTRAINT fk_passengers_schedule FOREIGN KEY (schedule_id) REFERENCES schedules(schedule_id),
    CONSTRAINT fk_passengers_class FOREIGN KEY (seat_class_id) REFERENCES seat_classes(seat_class_id),
    UNIQUE KEY unique_seat_per_trip (schedule_id, seat_class_id, seat_number)
);

CREATE TABLE reservations (
    reservation_id INT AUTO_INCREMENT PRIMARY KEY,
    booking_id INT NOT NULL UNIQUE,
    reservation_status ENUM('pending', 'paid', 'cancelled', 'expired', 'waiting') NOT NULL DEFAULT 'pending',
    reserved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL,
    CONSTRAINT fk_reservations_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE
);

CREATE TABLE payments (
    payment_id INT AUTO_INCREMENT PRIMARY KEY,
    booking_id INT NOT NULL UNIQUE,
    amount DECIMAL(10,2) NOT NULL,
    payment_method ENUM('bKash', 'Nagad', 'Rocket', 'Card') NOT NULL,
    payment_status ENUM('pending', 'paid', 'failed', 'refunded') NOT NULL DEFAULT 'pending',
    transaction_id VARCHAR(80) NOT NULL UNIQUE,
    paid_at TIMESTAMP NULL DEFAULT NULL,
    CONSTRAINT fk_payments_booking FOREIGN KEY (booking_id) REFERENCES bookings(booking_id) ON DELETE CASCADE
);

CREATE TABLE booking_audit (
    audit_id INT AUTO_INCREMENT PRIMARY KEY,
    booking_id INT,
    action_type VARCHAR(30) NOT NULL,
    old_status VARCHAR(30),
    new_status VARCHAR(30),
    changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE waiting_list (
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

DELIMITER $$
CREATE TRIGGER trg_booking_status_audit
AFTER UPDATE ON bookings
FOR EACH ROW
BEGIN
    IF OLD.booking_status <> NEW.booking_status THEN
        INSERT INTO booking_audit (booking_id, action_type, old_status, new_status)
        VALUES (NEW.booking_id, 'STATUS_UPDATE', OLD.booking_status, NEW.booking_status);
    END IF;
END$$

CREATE PROCEDURE sp_calculate_fare(
    IN p_from_station_id INT,
    IN p_to_station_id INT,
    IN p_seat_class_id INT
)
BEGIN
    SELECT
        r.route_id,
        r.distance_km,
        sc.class_name,
        sc.fare_per_km,
        ROUND(r.distance_km * sc.fare_per_km) AS base_fare,
        25 AS service_charge,
        ROUND(r.distance_km * sc.fare_per_km) + 25 AS total_fare
    FROM routes r
    JOIN seat_classes sc ON sc.seat_class_id = p_seat_class_id
    WHERE r.from_station_id = p_from_station_id
      AND r.to_station_id = p_to_station_id
    LIMIT 1;
END$$
DELIMITER ;

INSERT INTO users (full_name, email, phone, password_hash, role) VALUES
('Mama Ticket Admin', 'admin@mamaticket.com', '01700000000', '$2a$10$ehGjaVrPZHT6xyzHRd8TFOdniDkRlKwEebeFyfpKvFy7LaN2g0kKG', 'admin'),
('Demo Passenger', 'passenger@mamaticket.com', '01800000000', '$2a$10$WWWDCGVbkQC1WcAi0UAfSe3gL8qGcVCRYJ9RFQdDggU9scWVo6TbC', 'passenger');

INSERT INTO stations (station_name, city, division, distance_from_dhaka_km) VALUES
('Dhaka Kamalapur', 'Dhaka', 'Dhaka', 0),
('Airport Railway Station', 'Dhaka', 'Dhaka', 18),
('Chittagong', 'Chattogram', 'Chattogram', 350),
('Coxs Bazar', 'Coxs Bazar', 'Chattogram', 470),
('Sylhet', 'Sylhet', 'Sylhet', 319),
('Rajshahi', 'Rajshahi', 'Rajshahi', 343),
('Khulna', 'Khulna', 'Khulna', 404),
('Rangpur', 'Rangpur', 'Rangpur', 335),
('Dinajpur', 'Dinajpur', 'Rangpur', 413),
('Mymensingh', 'Mymensingh', 'Mymensingh', 122),
('Jamalpur Town', 'Jamalpur', 'Mymensingh', 177),
('Cumilla', 'Cumilla', 'Chattogram', 97),
('Brahmanbaria', 'Brahmanbaria', 'Chattogram', 109),
('Narsingdi', 'Narsingdi', 'Dhaka', 57),
('Jessore', 'Jessore', 'Khulna', 300),
('Pabna', 'Pabna', 'Rajshahi', 216),
('Ishwardi', 'Pabna', 'Rajshahi', 245),
('Kishoreganj', 'Kishoreganj', 'Dhaka', 135);

INSERT INTO seat_classes (class_name, fare_per_km) VALUES
('Shovon', 1.50),
('AC', 3.00),
('Cabin', 4.50);

INSERT INTO trains (train_name, train_code, train_type) VALUES
('Subarna Express', 'SUB-701', 'Intercity'),
('Mohanagar Provati', 'MHP-704', 'Intercity'),
('Parabat Express', 'PAR-709', 'Intercity'),
('Silkcity Express', 'SIL-753', 'Intercity'),
('Sundarban Express', 'SUN-725', 'Intercity'),
('Rangpur Express', 'RNG-771', 'Intercity'),
('Ekota Express', 'EKO-705', 'Intercity'),
('Jamuna Express', 'JAM-745', 'Intercity'),
('Coxs Bazar Express', 'COX-813', 'Intercity'),
('Madhumati Express', 'MAD-755', 'Intercity');

INSERT INTO routes (from_station_id, to_station_id, distance_km)
SELECT s1.station_id, s2.station_id,
       CASE
           WHEN s1.station_name = 'Dhaka Kamalapur' AND s2.station_name = 'Chittagong' THEN 350
           WHEN s1.station_name = 'Chittagong' AND s2.station_name = 'Dhaka Kamalapur' THEN 350
           ELSE ABS(s1.distance_from_dhaka_km - s2.distance_from_dhaka_km) + 55
       END AS distance_km
FROM stations s1
CROSS JOIN stations s2
WHERE s1.station_id <> s2.station_id;

INSERT INTO schedules (train_id, route_id, journey_date, departure_time, arrival_time)
SELECT 1, route_id, '2026-06-01', '07:00', '12:40' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Chittagong'
UNION ALL SELECT 2, route_id, '2026-06-01', '15:00', '20:50' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Chittagong' AND t.station_name = 'Dhaka Kamalapur'
UNION ALL SELECT 3, route_id, '2026-06-01', '06:20', '13:00' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Sylhet'
UNION ALL SELECT 4, route_id, '2026-06-01', '14:40', '20:15' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Rajshahi'
UNION ALL SELECT 5, route_id, '2026-06-01', '08:15', '16:10' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Khulna' AND t.station_name = 'Dhaka Kamalapur'
UNION ALL SELECT 6, route_id, '2026-06-01', '09:10', '17:45' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Rangpur'
UNION ALL SELECT 7, route_id, '2026-06-01', '10:00', '18:20' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Dinajpur'
UNION ALL SELECT 8, route_id, '2026-06-01', '16:30', '19:30' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Jamalpur Town'
UNION ALL SELECT 9, route_id, '2026-06-01', '07:30', '11:00' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Chittagong' AND t.station_name = 'Coxs Bazar'
UNION ALL SELECT 10, route_id, '2026-06-01', '13:00', '16:50' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Pabna'
UNION ALL SELECT 1, route_id, '2026-06-02', '07:00', '12:40' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Chittagong'
UNION ALL SELECT 3, route_id, '2026-06-02', '06:20', '13:00' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Sylhet'
UNION ALL SELECT 4, route_id, '2026-06-02', '14:40', '20:15' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Dhaka Kamalapur' AND t.station_name = 'Rajshahi'
UNION ALL SELECT 5, route_id, '2026-06-02', '08:15', '16:10' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Khulna' AND t.station_name = 'Dhaka Kamalapur'
UNION ALL SELECT 9, route_id, '2026-06-02', '07:30', '11:00' FROM routes r JOIN stations f ON f.station_id = r.from_station_id JOIN stations t ON t.station_id = r.to_station_id WHERE f.station_name = 'Chittagong' AND t.station_name = 'Coxs Bazar';

INSERT INTO seat_inventory (schedule_id, seat_class_id, total_seats, available_seats)
SELECT s.schedule_id, sc.seat_class_id,
       2,
       CASE WHEN MOD(s.schedule_id, 2) = 0 THEN 1 ELSE 2 END
FROM schedules s
CROSS JOIN seat_classes sc;
