FROM node:22.14.0-bookworm-slim

WORKDIR /opt/khatastock
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY config.js ./
COPY fixtures/demo.json fixtures/demo.json
COPY lib/ lib/
COPY routes/razorpay-sandbox.js routes/razorpay-sandbox.js
COPY scripts/razorpay-staging.js scripts/razorpay-staging.js

ENV NODE_ENV=production
ENV PORT=10000
EXPOSE 10000
USER node
CMD ["node", "scripts/razorpay-staging.js"]
