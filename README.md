# VigadoApp

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 22.1.8.

## Helyi API

Az API a filmeket, a székek állapotát, a jegyárat és a fizetési rendeléseket a `db.json` fájlban tárolja.
Ha kézzel módosítod a `db.json` fájlt (például egy film `posterUrl` értékét), előbb
állítsd le az API-t, majd a mentés után indítsd újra. A futó szerver memóriában tartja
az adatokat, ezért a külső fájlmódosításokat nem látja, és felül is írhatja őket.
Indítás előtt állítsd be a SimplePay sandbox titkos kulcsát a szerver termináljában. A titkos kulcsot ne tedd forráskódba vagy Gitbe.

```powershell
$env:SIMPLEPAY_MERCHANT = "PUBLICTESTHUF"
$env:SIMPLEPAY_SECRET_KEY = "a-sandbox-fiokod-titkos-kulcsa"
npm.cmd run api
```

A sandbox fizetőoldal címe `sb-checkout.simplepay.hu` is lehet; a szerver csak HTTPS-en és
az engedélyezett SimplePay sandbox domainekre irányít át.

Az API a SimplePay sandboxot használja, és az alábbi végpontokat biztosítja:

- `GET http://localhost:3000/movies`
- `GET http://localhost:3000/seats?movieId=movie-001`
- `POST http://localhost:3000/seat-actions` with `{ "movieId": "movie-001", "seatIds": ["A1"], "action": "reserve" }`
- `POST http://localhost:3000/payments` starts a sandbox checkout
- `GET http://localhost:3000/payments/{orderRef}/status` verifies the result with SimplePay
- `POST http://localhost:3000/simplepay/ipn` receives signed payment notifications
- `GET http://localhost:3000/settings` and `PUT http://localhost:3000/settings/ticket-price` manage the HUF seat price

The default price is 2500 HUF per seat and can be changed on the `/admin` page. The server calculates the total; it does not trust a price sent by the browser. Seats are marked as sold only after SimplePay confirms `FINISHED`. A SimplePay return to localhost is checked through its query API; to receive IPNs during local development, expose the API through a public HTTPS tunnel and configure that URL in the SimplePay sandbox account.

Az új vásárlások egylépcsős fizetésként indulnak (`twoStep: false`). A visszatérés után az
oldal rövid ideig ismételten ellenőrzi a végleges állapotot, amely kézzel is frissíthető.
Az előzőleg kétlépcsősként indított, `AUTHORIZED` állapotú tranzakciókat ez nem zárja le.

A `NOTAUTHORIZED` státusz sikertelen fizetést jelent: a székek ismét elérhetők. A sikeres
sandbox fizetéshez a SimplePay fizetőoldalán válassz sikeres tranzakcióhoz való tesztkártyát;
valódi bankkártyaadatokat ne használj. [SimplePay tesztkártyák](https://docs.simplepay.hu/hu/developer-tools/testing/test-card-numbers/).

The admin page is not authenticated and is for local demonstration only. If an older JSON Server is already running on port 3000, stop it with Ctrl+C before starting this API.

SimplePay's official developer documentation: [SimplePay developer portal](https://docs.simplepay.hu/hu/).

Run API tests with:

```bash
npm run test:api
```

## Development server

In a second terminal, start the Angular development server:

```bash
npm start
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Vitest](https://vitest.dev/) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.
