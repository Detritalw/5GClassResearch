'use strict';
const { mkdirSync, copyFileSync } = require('node:fs');
const { join } = require('node:path');
const dist = join(__dirname,'dist');
mkdirSync(dist,{recursive:true});
require('esbuild').buildSync({ entryPoints:[join(__dirname,'app.tsx')], bundle:true,minify:true,target:'es2022',outfile:join(dist,'app.js'),define:{'process.env.NODE_ENV':'"production"'} });
copyFileSync(require.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs'),join(dist,'pdf.worker.mjs'));
