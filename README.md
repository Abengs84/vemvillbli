# Vem vill bli miljonär – live tävling

Webbaserad tävling med tre vyer:

| Sida | URL | Målgrupp |
|------|-----|----------|
| **Admin** | `/admin` | Arrangör (dator) |
| **Spectator** | `/spectator` | Projektor / filmduk (1920×1080) |
| **Deltagare** | `/` | Mobiltelefoner (QR-kod på spectator) |

## Kom igång

```bash
npm install
cp .env.example .env
npm run dev
```

Öppna:

- Admin: http://localhost:3016/admin  
- Spectator: http://localhost:3016/spectator  
- Deltagare: http://localhost:3016/  

## Produktion (Linux VM)

1. Sätt i `.env`:
   ```
   NODE_ENV=production
   ADMIN_PASSWORD=ditt-starka-lösenord
   PORT=3016
   PUBLIC_URL=http://ER-VM-IP:3016
   ```
2. `npm start` (eller systemd / pm2)
3. Öppna spectator på projektorn – QR-koden pekar på `PUBLIC_URL` (roten)

Utan `PUBLIC_URL` används adressen deltagarens webbläsare ser (fungerar om alla är på samma nät).

## Flöde

1. Deltagare skannar QR och anger **unikt namn**.
2. Admin sparar/redigerar frågor, ställer in **tid per fråga** och **poäng**.
3. **Starta tävling** – deltagare väntar på första frågan.
4. **Nästa fråga** – timer startar (servern styr tiden).
5. Efter timeout: deltagare ser *Tiden är ute* / väntar; spectator visar fortfarande frågan.
6. Admin ser t.ex. *12 valde B* och går vidare med **Nästa fråga**.
7. **Avsluta tävling och visa poäng** – topp 10 + vinnare (oavgjort på sista frågan löses med snabbast svar i millisekunder).

## CSV-import

Kolumner: `fråga`, `A`, `B`, `C`, `D`, `rätt` (A–D), `poäng`  
Se `data/exempel-fragan.csv`.

## Säkerhet / refresh

- Deltagare identifieras med httpOnly-cookie – **uppdatera sidan** för att komma tillbaka.
- Ett svar per fråga; inget svar efter timeout.
- Nya namn kan inte gå med efter att tävlingen startat.
- Rätt svar visas inte i UI (endast för poängräkning i admin).

## Starta om

Knappen **Starta om backend** i admin nollställer deltagare och tävlingsläge (frågor i fil behålls).
