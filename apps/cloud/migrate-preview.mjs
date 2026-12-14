import { preview } from "./preview.mjs";

const app = await preview(process.env, false);
await app.close();
console.log("Carbon Cloud test database ready.");
