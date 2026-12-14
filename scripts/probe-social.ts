// Item 23w (23z adds ApeWisdom and Tradestie): one request per social source, sent the way the harvester sends it, to read why a
// source returns nothing. Prints only; no DB and no writes. The X request is a billed read.
//
// On the NAS:
//   docker compose --profile harvest build harvester
//   docker compose --profile harvest run --rm --no-deps -T harvester npx tsx scripts/probe-social.ts > scripts/output/probe-social-$(date +%F).txt

import "dotenv/config";
import { formatProbe, probeSocial } from "@/lib/harvester/social-probe";

probeSocial()
  .then((results) => {
    console.log(`Social source probe, ${new Date().toISOString()}\n\n${results.map(formatProbe).join("\n\n")}`);
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
