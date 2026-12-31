const { registerHooks } = require("node:module");
const { extname } = require("node:path");

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith(".") && !extname(specifier) ? `${specifier}.ts` : specifier, context);
  },
});
