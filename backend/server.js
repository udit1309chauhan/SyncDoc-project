const http = require('http');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const { Server } = require('socket.io');

const connectDB = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const documentRoutes = require('./routes/documentRoutes');
const { notFound, errorHandler } = require('./middleware/errorMiddleware');
const setupCollaborationSocket = require('./sockets/collaborationSocket');

// Load environment variables from backend/.env
dotenv.config();

// Connect to MongoDB
connectDB();

const app = express();
const server = http.createServer(app);

const clientUrl = process.env.CLIENT_URL || 'http://localhost:5173';

// Setup Socket.IO server with CORS
const io = new Server(server, {
  cors: {
    origin: clientUrl,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    credentials: true,
  },
});

// Make io accessible inside REST controllers (e.g., for restore broadcasts)
app.set('io', io);
setupCollaborationSocket(io);

// Middleware
app.use(
  cors({
    origin: clientUrl,
    credentials: true,
  })
);
app.use(express.json({ limit: '5mb' }));

// Simple health check route
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'SyncDoc API is running' });
});

// REST API routes
app.use('/api/auth', authRoutes);
app.use('/api/documents', documentRoutes);

// Error handling middleware
app.use(notFound);
app.use(errorHandler);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`SyncDoc server running on http://localhost:${PORT}`);
});
