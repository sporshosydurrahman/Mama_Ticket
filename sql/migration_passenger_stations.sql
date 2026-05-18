ALTER TABLE passengers
    ADD COLUMN from_station VARCHAR(100) NULL AFTER seat_class_id,
    ADD COLUMN to_station VARCHAR(100) NULL AFTER from_station;

UPDATE passengers p
JOIN schedules s ON s.schedule_id = p.schedule_id
JOIN routes r ON r.route_id = s.route_id
JOIN stations fs ON fs.station_id = r.from_station_id
JOIN stations ts ON ts.station_id = r.to_station_id
SET p.from_station = fs.station_name,
    p.to_station = ts.station_name
WHERE p.from_station IS NULL
   OR p.to_station IS NULL;

ALTER TABLE passengers
    MODIFY from_station VARCHAR(100) NOT NULL,
    MODIFY to_station VARCHAR(100) NOT NULL;
