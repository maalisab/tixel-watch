# tixel-watch

Checks Tixel every 5 minutes for cheap Lost Paradise 2026 "3 Day - General Admission" tickets
and sends a phone alert through ntfy when an adult listing is at or under the price limit.

- Price limit: `MAX_PRICE` in `.github/workflows/watch.yml` (currently $450, incl. fees)
- Alerts go to the ntfy topic stored in the repository secret `NTFY_TOPIC`
- Run it by hand from the Actions tab: "Tixel watch" > "Run workflow" (tick "test" to send a test alert)
