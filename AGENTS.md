# Repository Guidelines

## Continuing the build

Read [the roadmap](docs/roadmap.md) before milestone work. Check `git status -sb`
and `git log -1 --oneline` against its handoff. Follow the user's current scope.
When finishing a build step, update the handoff with evidence, unresolved
decisions and the next independently verifiable task. Keep demo writes isolated.

## Project Structure & Module Organization

KhataStock is a Node.js/Express point-of-sale, inventory, Khata ledger, and GST invoicing app. The entry point is `server.js`; `config.js` holds shop, tax, inventory, and coupon settings. HTTP handlers live in `routes/`; reusable business logic lives in `lib/` (pricing, tax, coupons, orders, inventory, ledger, storage, invoices, dates, and reports). Browser assets are in `public/`. Tests live in `test/`. Treat `data/db.json` as application data. See `docs/architecture.svg` for the architecture.

## Build, Test, and Development Commands

- Use Node 22.14.0, npm 10.9.2 and `npm ci`. Run `npm run demo` for isolated work.
- `npm start` uses persistent data on loopback (default port 3000; override with `PORT`).
- `node --test` runs the built-in Node.js test suite.
- `npm test` runs the same suite via the package script.
- See [PostgreSQL setup](docs/postgresql.md) for migration, import and the
  disposable database test configuration.
- No build or lint command is defined. If adding one, update `package.json` and this guide.

## Coding Style & Naming Conventions

Use the existing CommonJS style (`require` and `module.exports`) and two-space indentation. Preserve the repository’s lightweight JavaScript patterns: camelCase functions and variables, descriptive route filenames, and small focused `lib/` modules. Keep route handlers responsible for HTTP input and responses; put reusable calculations and business rules in `lib/`. Avoid adding dependencies for functionality that can be implemented with the existing stack.

## Testing Guidelines

Use `node:test` and `node:assert/strict` in `test/*.test.js`. Keep billing tests in memory. For changes to pricing, GST, coupons, stock, or Khata, check both the relevant library and its route callers. Invoice regressions should confirm that reprinting an order preserves the original charge after pricing rules change.

## Commit & Pull Request Guidelines

Recent Git history uses short, lowercase summary messages (for example, “invoice page for accountant”); follow that concise style and describe the change directly. Pull requests should explain user-visible behavior, list affected routes/modules, describe validation performed, and include screenshots for browser UI changes. Call out any changes to `data/db.json`, tax rules, coupon behavior, or configuration.

## Security & Configuration Tips

Keep credentials outside Git. See the [staff permissions pilot](README.md#staff-permissions-pilot)
for export credentials in local and staff mode. Use synthetic fixtures for evaluation and back up
`data/db.json` before intentional migrations. See [evaluation](docs/evaluation.md).
