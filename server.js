const express = require('express');
const cors = require('cors');
require('dotenv').config();

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Import Routes
const apiRoutes = require('./routes/apiRoutes');
const bookingController = require('./controllers/bookingController');
app.use('/api', apiRoutes);

// Database Test Route
const db = require('./config/database');
app.get('/test-db', async (req, res) => {
    try {
        const [rows] = await db.query('SELECT 1 + 1 AS solution');
        res.json({ success: true, message: 'Database Connected!', data: rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
    console.log(`Mama Ticket Server running on port ${PORT}`);
});

// Expire unpaid reservations every 15 seconds.
setInterval(() => {
    bookingController.expireReservations();
}, 15000);
