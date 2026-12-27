import { closeDb, initDb, seedCatalogIfEmpty } from '../db/index.js';
import { ensureDemoUser } from '../services/auth.js';

async function main() {
  const db = await initDb({ autoSeed: false });
  const summary = await seedCatalogIfEmpty(db, true);
  const demo = await ensureDemoUser();
  console.log(
    `Seeded ${summary.restaurants} restaurants, ${summary.dishes} dishes (${summary.flaggedInjections} prompt-injection descriptions flagged).`,
  );
  console.log(`Demo user ready: ${demo.email} (${demo.city}, ${demo.diet}, allergens: ${demo.allergens.join(', ')})`);
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
