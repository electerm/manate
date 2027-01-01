const { writeFileSync } = require("node:fs");

for (const [dir, type] of Object.entries({ esm: "module", cjs: "commonjs" })) {
  writeFileSync("dist/" + dir + "/package.json", JSON.stringify({ type }));
}
