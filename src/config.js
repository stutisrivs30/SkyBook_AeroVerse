import 'dotenv/config';
export const cfg = {
  port: +process.env.PORT || 5000,
  mongo: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/skybook',
  jwt: process.env.JWT_SECRET || 'dev-secret-change-me',
  client: process.env.CLIENT_URL || 'http://localhost:5173',
  rzpKey: process.env.RAZORPAY_KEY_ID,
  rzpSecret: process.env.RAZORPAY_KEY_SECRET,
  holdMin: 10,
  checkinOpenHours: +process.env.CHECKIN_OPEN_HOURS || 1000,
};
cfg.mock = !(cfg.rzpKey && cfg.rzpSecret);
export const MOCK_SECRET = 'skybook-mock-gateway-secret';
