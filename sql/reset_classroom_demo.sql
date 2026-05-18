USE mamaticket_db;

DELETE FROM bookings;

ALTER TABLE bookings AUTO_INCREMENT = 1;
ALTER TABLE passengers AUTO_INCREMENT = 1;
ALTER TABLE reservations AUTO_INCREMENT = 1;
ALTER TABLE payments AUTO_INCREMENT = 1;
ALTER TABLE waiting_list AUTO_INCREMENT = 1;

UPDATE seat_inventory
SET total_seats = 2,
    available_seats = CASE WHEN MOD(schedule_id, 2) = 0 THEN 1 ELSE 2 END;

UPDATE seat_inventory
SET total_seats = 2,
    available_seats = 2
WHERE schedule_id = 1;
