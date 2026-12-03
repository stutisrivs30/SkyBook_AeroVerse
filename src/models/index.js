import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const T = { timestamps: true };

export const User = model('User', new Schema({
  name: String, email: { type: String, unique: true, lowercase: true },
  password: String, role: { type: String, enum: ['passenger', 'admin'], default: 'passenger' },
}, T));

export const Airport = model('Airport', new Schema({
  iata: { type: String, unique: true }, name: String, city: String, country: String, lat: Number, lon: Number, tz: String,
}));

const flightSchema = new Schema({
  flightNo: String, airline: String, airlineCode: String, origin: String, destination: String,
  departure: Date, arrival: Date, durationMin: Number, stops: { type: Number, default: 0 },
  aircraft: String, gate: String, terminal: String,
  baseFare: Number, businessFare: Number,
  capacity: Number, rows: Number, businessRows: Number, bookedCount: { type: Number, default: 0 },
  seatsReady: { type: Boolean, default: false },
  status: { type: String, enum: ['scheduled', 'cancelled'], default: 'scheduled' },
}, T);
flightSchema.index({ origin: 1, destination: 1, departure: 1 });
export const Flight = model('Flight', flightSchema);

const seatSchema = new Schema({
  flightId: { type: Schema.Types.ObjectId, ref: 'Flight', required: true },
  seatNo: String, row: Number, cls: { type: String, enum: ['economy', 'business'] },
  status: { type: String, enum: ['available', 'held', 'booked'], default: 'available' },
  heldBy: { type: Schema.Types.ObjectId, ref: 'User' }, holdExpiresAt: Date,
  bookingId: { type: Schema.Types.ObjectId, ref: 'Booking' },
});
seatSchema.index({ flightId: 1, seatNo: 1 }, { unique: true });   // the double-booking guard
seatSchema.index({ status: 1, holdExpiresAt: 1 });
export const Seat = model('Seat', seatSchema);

const bookingSchema = new Schema({
  pnr: String, userId: { type: Schema.Types.ObjectId, ref: 'User' },
  flightId: { type: Schema.Types.ObjectId, ref: 'Flight' }, route: String,
  passengers: [{
    name: String, age: Number, gender: String, seatNo: String, cls: String,
    checkedIn: { type: Boolean, default: false }, boarded: { type: Boolean, default: false }, token: String,
  }],
  contact: { email: String, phone: String },
  amount: { base: Number, taxes: Number, total: Number },
  status: { type: String, enum: ['pending', 'confirmed', 'cancelled', 'failed'], default: 'pending' },
  orderId: String, paymentId: String,
  refund: { pct: Number, amount: Number, status: String },
  cancelledBy: String,
}, T);
// partial unique indexes: only enforced once the value exists (pending bookings have none)
bookingSchema.index({ pnr: 1 }, { unique: true, partialFilterExpression: { pnr: { $type: 'string' } } });
bookingSchema.index({ paymentId: 1 }, { unique: true, partialFilterExpression: { paymentId: { $type: 'string' } } });
bookingSchema.index({ userId: 1, createdAt: -1 });
bookingSchema.index({ route: 1, status: 1 });
export const Booking = model('Booking', bookingSchema);

const ph = new Schema({ origin: String, destination: String, date: Date, fare: Number });
ph.index({ origin: 1, destination: 1, date: 1 });
export const PriceHistory = model('PriceHistory', ph);

export const AuditLog = model('AuditLog', new Schema({
  action: String, actor: String, actorRole: String, entity: String, entityId: String, meta: Schema.Types.Mixed,
}, T));
