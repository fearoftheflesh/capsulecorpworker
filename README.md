# DBZ private browser draft
1. Rotate the previously shared bot token and Pixeldrain key. Copy .env.example to .env and fill in replacement secrets and comma-separated Discord user IDs. Enable User Install in Discord Developer Portal if desired.
2. Import this folder into Vercel as a project (Other framework). Set all five environment variables from .env in Vercel. Deploy.
3. Set Discord Developer Portal > General Information > Interactions Endpoint URL to https://YOUR-PROJECT.vercel.app/api/interactions.
4. With Node 20+ run `node --env-file=.env register.js` locally. Install the application with applications.commands scope. Try /browse in a DM.
5. Check the episode menu, file sizes, Watch and Download. Test seeking in Discord. The current workers receive ordinary URLs, not expiring URLs. Links may be shared outside Discord. Only expose files you are authorized to share.

Local test: `npm test`. Uses fixture data, not live credentials. The catalog currently uses Pixeldrain's account upload listing /api/user/files, not recursive filesystem traversal; filesystem-only files may be absent. Live API schema, Vercel deployment, and Discord playback have not been verified. Worker selection is random, not health-checked. Cache is per warm serverless instance. Only MP4 files matching [V3] and the episode naming pattern are included.
