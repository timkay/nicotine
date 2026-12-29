// The mobile window owns login state. There is no desktop login command.
export function startupArguments() { return []; }
export function windowLogin(app) { return app.login ?? {enabled: () => false, set() {}}; }
