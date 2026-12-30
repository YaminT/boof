# Painter Shop

A small executable domain library used as the Painter sample project. It has six modules
(Catalog, Cart, Checkout, Payments, Auth, Notifications), in-memory stores and a fake payment
gateway. It needs no web server, secrets, real payments, email, model or network calls.

## Run the tests

From this directory (or `npx vitest run --root examples/painter-shop` from the repository root):

```
npx vitest run
```

## Demo in Boof

From the repository root, copy the sample into a fresh scratch project with a local Git base:

```
node --import tsx scripts/painter-shop-demo.ts
```

It prints the scratch project location and refuses to overwrite an existing destination. The
runner stays off; nothing is queued until you queue a task yourself.

## Module map

Seven cross-module value imports make up the baseline map:

- Checkout → Cart, Payments, Auth, Notifications (all from `checkout/order/place-order.ts`)
- Cart → Catalog
- Payments → Auth
- Notifications → Auth

`painter.modules.json` declares the sections and their purposes. It declares no arrows.
