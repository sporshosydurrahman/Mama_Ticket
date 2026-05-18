const express = require('express');
const router = express.Router();

const authController = require('../controllers/authController');
const trainController = require('../controllers/trainController');
const bookingController = require('../controllers/bookingController');
const { authenticate, requireAdmin } = require('../middleware/authmiddleware');

router.post('/auth/register', authController.register);
router.post('/auth/login', authController.login);

router.get('/stations', trainController.getStations);
router.get('/seat-classes', trainController.getSeatClasses);
router.get('/fare', trainController.calculateFare);
router.get('/trains/search', trainController.searchTrains);
router.get('/schedules', trainController.getSchedules);

router.post('/reservations', authenticate, bookingController.reserveSeat);
router.post('/payments', authenticate, bookingController.makePayment);
router.get('/tickets/me', authenticate, bookingController.getMyTickets);
router.get('/tickets/pnr/:pnr', bookingController.getPnrStatus);
router.get('/bookings/:id', authenticate, bookingController.getBookingDetails);
router.put('/bookings/:id', authenticate, bookingController.updateBooking);
router.delete('/bookings/:id', authenticate, bookingController.cancelBooking);

router.get('/admin/dashboard', authenticate, requireAdmin, bookingController.getAdminDashboard);
router.get('/admin/bookings', authenticate, requireAdmin, bookingController.getAllBookings);
router.get('/admin/schedules', authenticate, requireAdmin, trainController.getSchedules);

module.exports = router;
