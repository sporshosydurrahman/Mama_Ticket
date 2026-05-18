const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/database');

const jwtSecret = process.env.JWT_SECRET || 'mama-ticket-dev-secret';

const createToken = (user) => jwt.sign(
    { id: user.user_id, role: user.role, name: user.full_name },
    jwtSecret,
    { expiresIn: '1d' }
);

exports.register = async (req, res) => {
    const { fullName, email, phone, password } = req.body;

    if (!fullName || !email || !phone || !password) {
        return res.status(400).json({ message: 'Full name, email, phone and password are required.' });
    }

    try {
        const passwordHash = await bcrypt.hash(password, 10);
        const [result] = await db.query(
            `INSERT INTO users (full_name, email, phone, password_hash, role)
             VALUES (?, ?, ?, ?, 'passenger')`,
            [fullName, email, phone, passwordHash]
        );

        const user = {
            user_id: result.insertId,
            full_name: fullName,
            email,
            phone,
            role: 'passenger'
        };

        res.status(201).json({ message: 'Account created successfully.', token: createToken(user), user });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ message: 'Email or phone already exists.' });
        }
        res.status(500).json({ message: 'Registration failed.', error: error.message });
    }
};

exports.login = async (req, res) => {
    const { identifier, password } = req.body;

    if (!identifier || !password) {
        return res.status(400).json({ message: 'Email/phone and password are required.' });
    }

    try {
        const [rows] = await db.query(
            `SELECT user_id, full_name, email, phone, password_hash, role
             FROM users
             WHERE email = ? OR phone = ?
             LIMIT 1`,
            [identifier, identifier]
        );

        if (rows.length === 0) {
            return res.status(401).json({ message: 'Invalid login credentials.' });
        }

        const user = rows[0];
        const validPassword = await bcrypt.compare(password, user.password_hash);
        if (!validPassword) {
            return res.status(401).json({ message: 'Invalid login credentials.' });
        }

        delete user.password_hash;
        res.json({ message: 'Login successful.', token: createToken(user), user });
    } catch (error) {
        res.status(500).json({ message: 'Login failed.', error: error.message });
    }
};
