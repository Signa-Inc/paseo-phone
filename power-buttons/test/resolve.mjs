// Node требует расширения в import, а плагин пишется без них: подставляем «.ts».
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.\w+$/.test(specifier)) return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});
