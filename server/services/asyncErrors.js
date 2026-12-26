/**
 * Express 4 ignores promises returned by handlers: a rejected async route would surface as an
 * unhandled rejection and end the process. Pass such errors to Express's error handler instead
 * (the same approach as the express-async-errors package). Load before any route is created.
 */
const Layer = require('express/lib/router/layer');

if (!Layer.prototype.__nodecastAsync) {
    const original = Layer.prototype.handle_request;
    Layer.prototype.handle_request = function handle(req, res, next) {
        const fn = this.handle;
        if (fn.length > 3) return original.call(this, req, res, next);
        try {
            const result = fn(req, res, next);
            if (typeof result?.catch === 'function') result.catch(err => next(err || new Error('Request failed')));
        } catch (err) {
            next(err);
        }
    };
    Layer.prototype.__nodecastAsync = true;
}
