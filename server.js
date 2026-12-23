const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const pendingOrders = new Map();
const PRODUCTS = [
  { name: 'Everyday Ivory Kurta', price: 249000 },
  { name: 'Weekend Navy Overshirt', price: 289000 },
  { name: 'Everyday Charcoal Shirt', price: 199000 },
  { name: 'Olive Weekend Crew', price: 229000 }
];
const MIME = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.ico': 'image/x-icon' };

function loadLocalEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#') || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, double, single) => double ?? single);
  }
}
loadLocalEnv();

function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 12000) throw new Error('Request is too large.');
  }
  try { return JSON.parse(raw || '{}'); }
  catch { throw new Error('Invalid request.'); }
}

function paymentKeys() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret || keyId.includes('your_key_id') || keySecret.includes('your_test_key_secret')) return null;
  return { keyId, keySecret };
}

async function createOrder(req, res) {
  const keys = paymentKeys();
  if (!keys) return sendJson(res, 503, { error: 'Razorpay is not configured. Add your merchant API keys to the local .env file.' });
  let body;
  try { body = await readJson(req); }
  catch (error) { return sendJson(res, 400, { error: error.message }); }
  const productIndex = Number(body.productIndex);
  const product = PRODUCTS[productIndex];
  const size = String(body.size || '').toUpperCase();
  if (!product || !['S', 'M', 'L', 'XL', 'XXL'].includes(size)) return sendJson(res, 400, { error: 'Choose a valid product and size.' });

  try {
    const credentials = Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64');
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: product.price, currency: 'INR', receipt: `vera_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, notes: { product: product.name, size } })
    });
    const result = await response.json();
    if (!response.ok) return sendJson(res, 502, { error: result.error?.description || 'Razorpay could not create the order.' });
    pendingOrders.set(result.id, { amount: result.amount, createdAt: Date.now() });
    return sendJson(res, 200, { id: result.id, amount: result.amount, currency: result.currency, keyId: keys.keyId, product: product.name, size });
  } catch {
    return sendJson(res, 502, { error: 'Could not reach Razorpay. Check the server connection and try again.' });
  }
}

async function verifyPayment(req, res) {
  const keys = paymentKeys();
  if (!keys) return sendJson(res, 503, { error: 'Razorpay is not configured.' });
  let body;
  try { body = await readJson(req); }
  catch (error) { return sendJson(res, 400, { error: error.message }); }
  const orderId = String(body.razorpay_order_id || '');
  const paymentId = String(body.razorpay_payment_id || '');
  const signature = String(body.razorpay_signature || '');
  if (!orderId || !paymentId || !/^[a-f0-9]{64}$/i.test(signature)) return sendJson(res, 400, { verified: false, error: 'Payment details are incomplete.' });
  const pending = pendingOrders.get(orderId);
  if (!pending || Date.now() - pending.createdAt > 30 * 60 * 1000) {
    pendingOrders.delete(orderId);
    return sendJson(res, 400, { verified: false, error: 'This checkout has expired. Contact VERA if payment was taken.' });
  }
  const expected = crypto.createHmac('sha256', keys.keySecret).update(`${orderId}|${paymentId}`).digest();
  const actual = Buffer.from(signature, 'hex');
  const verified = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  if (!verified) return sendJson(res, 400, { verified: false, error: 'Payment verification failed. Please contact VERA before placing another order.' });
  try {
    const credentials = Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64');
    const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { authorization: `Basic ${credentials}` } });
    const payment = await response.json();
    if (!response.ok || payment.order_id !== orderId || payment.amount !== pending.amount) return sendJson(res, 400, { verified: false, error: 'The payment does not match this order.' });
    if (payment.status !== 'captured') return sendJson(res, 409, { verified: false, error: 'Payment is not captured yet. Check the Razorpay Dashboard before dispatching this order.' });
    pendingOrders.delete(orderId);
    return sendJson(res, 200, { verified: true, status: payment.status });
  } catch {
    return sendJson(res, 502, { verified: false, error: 'Could not confirm the payment status with Razorpay. Check the Razorpay Dashboard before dispatching.' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'POST' && url.pathname === '/api/create-order') return createOrder(req, res);
  if (req.method === 'POST' && url.pathname === '/api/verify-payment') return verifyPayment(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });

  const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const target = path.resolve(ROOT, requested);
  const relative = path.relative(ROOT, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return sendJson(res, 403, { error: 'Forbidden.' });
  fs.readFile(target, (error, content) => {
    if (error) return sendJson(res, error.code === 'ENOENT' ? 404 : 500, { error: 'File not found.' });
    res.writeHead(200, { 'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : content);
  });
});

server.listen(PORT, () => console.log(`VERA storefront running at http://localhost:${PORT}`));
