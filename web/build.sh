#!/bin/sh
set -eu
npm run build
rm -rf web/site
mkdir -p web/site/core web/site/runtime web/site/examples
cp web/index.html web/style.css web/app.js web/site/
cp src/*.res.mjs web/site/core/
cp -R node_modules/@rescript/runtime/lib web/site/runtime/
for license in LICENSE license LICENSE.md; do
  if test -f node_modules/@rescript/runtime/"$license"; then cp node_modules/@rescript/runtime/"$license" web/site/runtime/; fi
done
cp examples/interrupted.json examples/recovered.json web/site/examples/
node --input-type=module -e 'import fs from "node:fs"; fs.writeFileSync("web/site/source.json",JSON.stringify({revision:process.env.GITHUB_SHA})+"\n");'
touch web/site/.nojekyll
