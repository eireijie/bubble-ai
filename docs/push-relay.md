# The push relay

Apple only delivers notifications to the Bubble AI iPhone app when they're signed with the key of whoever publishes the app. That key can't ship inside Bubble AI: anyone could pull it out and notify every phone. So a server without an Apple key of its own sends iPhone notifications through a small relay on Bubble AI's website (`site/functions/_push.ts`), which holds the key, signs them and passes them to Apple.

Nothing needs setting up. Someone allows notifications in the app, and they work.

A server with its own key, for its own build of the app, sends straight to Apple and never uses the relay: see [the deploy guide](deploy.md#push-notifications-for-the-ios-app). Android doesn't use the relay.

## How a notification gets there

1. **The server introduces itself.** The first time an iPhone app signs in to it and asks about notifications (`GET /api/me/push?relay=1`), the server asks the relay for an id and a secret (`POST /push/server`) and keeps them. Each workspace has its own.
2. **The phone signs up, and proves it's that phone.** Once notifications are allowed, the app sends the relay its Apple token (`POST /push/register`). The relay sends a one-time code to that phone through Apple, without showing anything. The app answers with the code, its token and the server's id (`POST /push/confirm`) and gets a **handle**, which it gives to the server. At later launches the app shows its handle and needs no code.
3. **The server sends.** It gives the relay the handle and the notification, with its id and secret (`POST /push/send`). The relay signs it, passes it to Apple and returns Apple's answer.
4. **The phone signs out.** The app tells the relay to forget the handle (`POST /push/forget`), and so does the server. Whichever of them can't reach the relay tells it later. Turning notifications off in iPhone settings does the same, the next time the app is opened.

Knowing a phone's Apple token isn't enough to notify it: only the phone gets the code. A handle works only for the server it was made for, and another server that gets hold of one gets the same answer as for a handle that never existed. The relay's address is built into the app, so a server can't have the token sent anywhere else.

An iPhone app from before the relay can't use it. It keeps working, and is only notified by servers with their own key.

## What the relay knows

| | |
| --- | --- |
| **Keeps** | For each server, its id, a hash of its secret, and how many notifications it sent in the last hour it sent any. For each phone, its Apple token (encrypted), which app, which server, and the same count. |
| **Keeps briefly** | Unanswered codes and counts of newcomers. They're no use after an hour, and are cleared when someone next signs up. Internet addresses are scrambled before they're counted. |
| **Forgets by itself** | A server no phone uses, a day after it was last in touch. A server that hasn't been in touch for half a year, with its phones. |
| **Sees but never keeps or logs** | A notification's text, such as who wrote and the start of the message. |

Apple sees the text too, as it does with any notification. The database alone can't notify anyone or say which phones are in it: phones' tokens and the shared Apple sign-in are encrypted with a key made from the Apple key, which is a secret of the site and isn't in the database. If the Apple key is ever replaced, each phone signs up again when its app is next opened.

Not built yet: sealing the text so that only the phone can read it. That needs a notification extension in the iPhone app.

## Limits

They're roomy for real use and useless for spam. Past one, the relay answers 429 and that notification isn't sent; the message is still in the app.

| What | Limit |
| --- | --- |
| Notifications to one phone from one server | 20 a minute, 120 an hour |
| Notifications from one server (each workspace) | 600 an hour |
| New servers from one internet address | 10 an hour |
| Codes asked for from one internet address | 200 an hour |
| Codes for one phone | 6 an hour from one internet address, 60 in all. Any code that reached the phone in the last hour lets it in, so someone else using these up doesn't keep it out |

An IPv6 network (a /64) counts as one address.

## Turning it off

- For the whole server: `BUBBLE_PUSH_RELAY=off`. It can also be the address of another relay.
- For one workspace, as its owner: `PUT /api/settings/push/relay` with `{"on": false}`. `GET` shows whether it's on, and whether it's used.

Either way the server tells the relay to forget its phones, and then doesn't contact it again. A server no iPhone app has signed in to never contacts it at all. Adding an Apple key of your own does the same as turning it off; each phone is notified again once its app is opened.

## Running the relay

It's part of the website's Cloudflare Pages project (`site/`), and needs two things there. Until it has both, `GET /push/status` says `{"available": false}` and servers carry on without it.

1. **The database.** In `site/`:
   ```bash
   npx wrangler d1 create bubble-ai-push
   ```
   Put the id it prints in `wrangler.toml` (the commented `d1_databases` lines), then make the tables:
   ```bash
   npx wrangler d1 migrations apply bubble-ai-push --remote
   ```
2. **The Apple key**, as secrets of the Pages project. Each command asks for its value:
   ```bash
   npx wrangler pages secret put APNS_KEY --project-name bubble-ai
   npx wrangler pages secret put APNS_KEY_ID --project-name bubble-ai
   npx wrangler pages secret put APNS_TEAM_ID --project-name bubble-ai
   ```
   `APNS_KEY` is the whole `.p8` file. `APNS_TOPICS` (default `ai.bubbleai.ios`) lists the apps it may notify.

Then `npm run deploy`, and check `https://<site>/push/status`.

**What it costs.** Each notification writes two database rows. Cloudflare's free plan allows 100,000 a day and 100,000 requests a day for the whole site, so about 50,000 notifications a day for everyone together. A few busy or hostile servers could use that up, and then nobody's notifications go out until midnight UTC. Before many people depend on it, move to a paid plan and add a Cloudflare rate-limiting rule for `/push/`.

Apple's push service speaks only HTTP/2. Cloudflare's network uses it for a Worker's requests, but its documentation doesn't promise that, and `wrangler dev` on your own computer can't do it at all. **Check a real notification after deploying**, on a real iPhone: signing up depends on a silent push, which Apple may delay, above all in Low Power Mode or with Background App Refresh off. To try the rest locally, point `APNS_ORIGIN` at a stand-in for Apple.

The relay is written against web standards and a small part of D1's interface, so it can also run on an ordinary server if Cloudflare ever stops being an option.
