# Capsule Corp Discord player v0.3

The existing private `/browse` menu now puts the episode's signed MP4 in a Discord Media Gallery. Watch opens the same URL in a browser. Download requests an attachment. Both links expire three hours after selection. Back and a new selection issue fresh links. Existing command registration stays in place.

## Deploy the Worker first

1. In Cloudflare, open **Workers & Pages → Create application → Start with Hello World**. Create a Worker named `capsulecorp-stream`. In **Edit code**, replace the starter with the entire contents of `setup/capsulecorp-stream.js` and deploy it as a JavaScript module. The script is already bundled. Use a current compatibility date.
2. Generate a random signing secret once. A password manager can generate 64 random alphanumeric characters, or run `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Keep it private. Copy exactly the same value to both services.
3. In Worker **Settings → Variables and Secrets**, add two values as **Secret** and deploy the settings.

| Cloudflare name | Value |
| --- | --- |
| `PIXELDRAIN_API_KEY` | Key from the paid account with file read access. Only Cloudflare needs this key. |
| `STREAM_SIGNING_SECRET` | The new random value. Use at least 32 characters. |

4. Copy the actual HTTPS origin shown under **Domains & Routes**, including the account subdomain. Use the public Worker origin without a path or query. A request to the root returns 403 by design when configured. Discord must be able to fetch the signed paths without a login, browser challenge or cookie.

Alternatively, run `npm ci`, `npx wrangler login`, `npm run worker:deploy`, then `npx wrangler secret put PIXELDRAIN_API_KEY` and `npx wrangler secret put STREAM_SIGNING_SECRET`. Enter values at the prompts. Use one deployment method. The CLI bundles from `worker/index.js` and `lib/` using `wrangler.jsonc`. The dashboard copy is a snapshot. Rebuild it after changes with `npx wrangler deploy --dry-run --outdir build` and copy the generated index.js.

## Update Vercel

1. In the existing project's **Settings → Environment Variables**, set `STREAM_WORKER_URL` to the Worker origin and `STREAM_SIGNING_SECRET` to the identical signing value for Production. Keep the existing `DISCORD_PUBLIC_KEY` and comma-separated `ALLOWED_USER_IDS`. Do not put the Pixeldrain key in Vercel. Avoid putting secrets in Git, files for upload or chat.
2. Extract the ZIP. Merge its contents at the root of the existing bot repo, including `api/`, `lib/`, `public/`, `package.json`, `package-lock.json` and `vercel.json`. Preserve local settings. Use the **Other** framework preset, Node.js 24, standard npm install and no custom build command. Deploy the updated project with the new environment variables.
3. The existing Discord interactions URL stays `https://capsulecorpworker-priv.vercel.app/api/interactions`. Only Discord sends signed POST requests there. The homepage shows a short instruction. The bot token and application ID are only used if registering a new command. Existing installations do not need to run `register.js`.

## Test

- In Discord, start a fresh `/browse` → Saiyan Arc → 001. Check the private video, play, seek, Watch, Download and Back. Test a later page too.
- A Media Gallery with a direct URL requests native playback. Discord decides whether to render and play the file. Large videos, client settings, media proxy limits and source quotas can prevent this. The fallback buttons remain usable. If Discord rejects the gallery with HTTP 400, the bot retries with controls only.
- For a command-line check after deployment, run `npm ci`, then set only `STREAM_WORKER_URL` and `STREAM_SIGNING_SECRET` in a local, untracked `.env.local` file and run `npm run worker:probe`. It checks the first episode with HEAD, a 32-byte range and download HEAD without printing links. Expect 200, 206, 200.
- `npm test` runs local tests with mock services. `npm run worker:check` checks Cloudflare packaging without deployment.

| Symptom | Check |
| --- | --- |
| Access denied | Add your Discord user ID to `ALLOWED_USER_IDS` and redeploy Vercel. |
| 403 on a signed link | Reselect the episode. Confirm identical secrets and an unmodified query string. |
| 404 | Check file membership and availability. The bot caches albums for five minutes and the Worker for one minute. |
| 429 or 502 | Check account limits, key permissions, album access and Pixeldrain availability. |
| 503 | Set both Cloudflare secrets. |
| Watch works but no player | Test another Discord client with previews enabled. Discord may decline to proxy the file. |

## Access and costs

The four album IDs are shared in `lib/albums.js`. Vercel reads public metadata only. The Worker checks the URL signature, expiration, album and episode before fetching media with HTTP Basic authentication. It forwards single byte ranges and streams the response without storing the file. A shared link is usable by anyone who obtains it until expiry. Discord may cache media. Avoid logging signed URLs. Rotate the signing secret on both services to revoke outstanding links at the Worker.

Use media you have permission to stream. Confirm your Pixeldrain plan supports paid transfers and hotlinking and that your Cloudflare plan permits the video traffic. Playback, seeking, downloads and Discord's own requests can consume transfer. No live credentials or video files are included.
