/**
 * CSS Modules in tests: `styles.roomCard` is the plain class `room-card`, so
 * tests can find elements by class, and no stylesheet is applied to jsdom
 * (hover-only controls stay reachable, as before CSS Modules).
 */
const kebab = (key: string) => key.replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());

export default new Proxy({} as Record<string, string>, {
  get: (_, key) => (typeof key === "string" ? kebab(key) : undefined),
});
