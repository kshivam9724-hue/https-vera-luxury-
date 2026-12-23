# Razorpay setup

The storefront uses Razorpay Standard Checkout for UPI and card payments. The browser never receives the Razorpay secret key. The Node server creates each Razorpay order and checks the checkout signature before showing a successful payment state.

## Configure test payments

1. Create or sign in to your Razorpay merchant account and generate **Test Mode** API keys in the Razorpay Dashboard.
2. Copy `.env.example` to `.env` in this folder.
3. Put the Test Key ID in `RAZORPAY_KEY_ID` and the Test Key Secret in `RAZORPAY_KEY_SECRET` in `.env`. Keep `.env` private; it is excluded from Git.
4. Run `npm start` and open `http://localhost:3000`.
5. Place a test order. Test payments do not charge a real card or UPI account.

## Go live

Finish Razorpay's merchant onboarding and use the Live Mode API keys only in the server's private environment. Deploy this Node app behind HTTPS, add the live keys to the hosting provider's secret environment settings, and make a small controlled live payment before accepting orders. The merchant Dashboard/webhooks should also be used to confirm captured payments before fulfilment.

Never add the Key Secret to `index.html`, send it over WhatsApp, or commit `.env` to Git.
