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

## Admin és alkalmazotti bejelentkezés

Első használatkor állítsd le az API-t (`Ctrl+C`), majd ugyanebben a projektmappában futtasd:

```powershell
npm.cmd run setup-admin -- FELHASZNALONEV
```

Add meg egy meglévő aktív admin felhasználónevét. Ha még nincs aktív adminfiók, a parancs
létrehozza az elsőt a megadott névvel. A jelszót kétszer, a terminálban kell megadni;
nem látható gépelés közben. Legalább 12 karakteres legyen. Ezután indítsd újra az API-t
az eredeti, SimplePay-kulccsal beállított terminálban (`npm.cmd run api`).
Ne futtasd a jelszóbeállítást működő API mellett, mert az adatbázis memóriában is létezik.

Az adminoldalon az új és a régi fiókokhoz a **Jelszó** gombbal külön jelszót kell beállítani,
mielőtt bejelentkezhetnek. A pénztáros az alkalmazotti oldalra léphet be, az adminisztrátor
mindkettőre. Az inaktiválás és a jelszócsere megszünteti az érintett fiók munkameneteit.
Az API újraindítása vagy 8 óra elteltével újra be kell jelentkezni.
A jelszavak scrypt-tel hash-elve tárolódnak, nem olvasható formában.

Ez továbbra is helyi demó: a localhoston HTTP-t használ, a munkamenetek memóriában vannak,
és nem alkalmas nyilvános vagy éles üzemre. Az admin- és pénztári API-k szerepkört
ellenőriznek.

## Pénztár

Az alkalmazotti oldalon film és szabad székek választása után helyszíni foglalás vagy
jegyeladás rögzíthető. Az eladás gomb a helyszíni fizetés megtörténtét rögzíti; nem
kapcsolódik pénztárgéphez, bankkártyaterminálhoz vagy számlázóhoz. Meglévő online vagy
helyszíni foglalás azonosítója alapján a teljes foglalás jegyei egyszerre kiadhatók.
Az online foglalás visszaigazolása tartalmazza ezt az azonosítót.

Az új foglalások a foglaláskori jegyárat őrzik; korábbi, ár nélkül tárolt foglalásnál
a kiadáskori aktuális filmár érvényes. A pénztár a végösszeget minden művelet előtt mutatja,
és árváltozás esetén új ellenőrzést kér. A korábban lefoglalt, később adminisztrátori
tiltással ellátott szék jegye kiadható; új foglalás vagy eladás tiltott székre nem készülhet.
Az online és pénztári műveletek ugyanazokat a filmenkénti székeket használják. A
versenyhelyzeteket az egyetlen futó API-folyamat szerveroldalon ellenőrzi; ez nem
több szerverpéldányos adatbázis-megoldás. Külön helyszínek, termek és időpontos
előadások továbbra nincsenek.

Az API a SimplePay sandboxot használja, és az alábbi végpontokat biztosítja:

- `GET http://localhost:3000/movies`
- `GET http://localhost:3000/seats?movieId=movie-001`
- `POST http://localhost:3000/seat-actions` with `{ "movieId": "movie-001", "seatIds": ["A1"], "action": "reserve" }`
- `POST http://localhost:3000/payments` starts a sandbox checkout
- `GET http://localhost:3000/payments/{orderRef}/status` verifies the result with SimplePay
- `POST http://localhost:3000/simplepay/ipn` receives signed payment notifications
- `GET http://localhost:3000/settings` and `PUT http://localhost:3000/settings/ticket-price` manage the HUF seat price
- `GET` / `PUT http://localhost:3000/movie-prices/{movieId}` get or change a movie's ticket price
- `POST http://localhost:3000/seat-blocks` sets `{ "movieId": "movie-001", "seatId": "A1", "blocked": true }` (or `false` to unblock)
- `GET http://localhost:3000/admin/bookings` lists reservations and payment attempts with their stored status, without payment or customer details
- `GET` / `POST http://localhost:3000/admin/accounts` lists and creates accounts (`name`, `username`, `role`: `admin` or `cashier`)
- `PUT http://localhost:3000/admin/accounts/{id}` updates the name, username and role; `PATCH http://localhost:3000/admin/accounts/{id}/active` sets `{ "active": false }` or `{ "active": true }`
- `PUT http://localhost:3000/admin/accounts/{id}/password` sets an account password
- `POST http://localhost:3000/auth/login`, `GET /auth/session` and `POST /auth/logout` manage local sessions
- `GET http://localhost:3000/employee/reservations?movieId=movie-001` lists active reservations for a movie
- `POST http://localhost:3000/employee/seat-actions` records a cashier `reserve` or `purchase` with `movieId`, `seatIds`, and `expectedTicketPriceHuf`
- `POST http://localhost:3000/employee/reservations/{id}/issue` issues all seats in a reservation with `expectedTicketPriceHuf`

A felhasználónevek az inaktív fiókok között is egyediek, kis- és nagybetűtől függetlenül.
Az inaktiválás visszavonható.

Az adminoldali foglaláslista a meglévő foglalásokat és fizetési kísérleteket mutatja;
a sikeres online vásárlás nem szerepel kétszer; foglalásból történt jegykiadásnál
az eredeti foglalás és a hozzá tartozó helyszíni eladás külön is látható.
A lista frissítőgombja újra lekéri a tárolt
állapotokat, de önmagában nem kérdez le új állapotot a SimplePaytől. A lista az
azonosítót, filmet, székeket és állapotot mutatja; filmcímre és állapotra is szűrhető.
A modell nem tárol külön előadást,
helyszínt, termet vagy előadási időpontot.

The default price is 2500 HUF per seat. On `/admin`, select a movie to set its price and block or unblock seats for both reservations and purchases. The default price still applies to movies without an individual price. Blocking a seat does not alter an existing reservation, sale, or pending payment; unblocking it does not make an occupied seat available. The server calculates the total; it does not trust a price sent by the browser. Online purchases are marked as sold only after SimplePay confirms `FINISHED`; cashier sales are recorded directly by an authenticated employee. A SimplePay return to localhost is checked through its query API; to receive IPNs during local development, expose the API through a public HTTPS tunnel and configure that URL in the SimplePay sandbox account.

Az új vásárlások egylépcsős fizetésként indulnak (`twoStep: false`). A visszatérés után az
oldal rövid ideig ismételten ellenőrzi a végleges állapotot, amely kézzel is frissíthető.
Az előzőleg kétlépcsősként indított, `AUTHORIZED` állapotú tranzakciókat ez nem zárja le.

A `NOTAUTHORIZED` státusz sikertelen fizetést jelent: a székek ismét elérhetők. A sikeres
sandbox fizetéshez a SimplePay fizetőoldalán válassz sikeres tranzakcióhoz való tesztkártyát;
valódi bankkártyaadatokat ne használj. [SimplePay tesztkártyák](https://docs.simplepay.hu/hu/developer-tools/testing/test-card-numbers/).

If an older JSON Server is already running on port 3000, stop it with Ctrl+C before starting this API.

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
