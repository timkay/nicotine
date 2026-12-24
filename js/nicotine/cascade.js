// Pure placement policy, shared by native adapters. Cocoa's Y axis points up.
// Each axis reverses independently; a window too large for the margin is fitted.
export function cascadeFrame(cursor, frame, area, yUp = false) {
  const margin = 12, step = 32;
  const position = [], directions = [];
  for (let axis = 0; axis < 2; axis++) {
    const extent = Math.min(frame[axis + 2], area[axis + 2]);
    const inset = Math.min(margin, Math.max(0, (area[axis + 2] - extent) / 2));
    const low = area[axis] + inset, high = area[axis] + area[axis + 2] - extent - inset;
    const clamp = value => Math.max(low, Math.min(high, value));
    const key = axis === 0 ? 'x' : 'y', directionKey = axis === 0 ? 'dx' : 'dy';
    let direction = cursor[directionKey] === -1 ? -1 : cursor[directionKey] === 1 ? 1 : axis === 1 && yUp ? -1 : 1;
    let value = Number.isFinite(cursor[key]) ? clamp(cursor[key]) : clamp(frame[axis]);
    if (Number.isFinite(cursor[key])) {
      if (value + direction * step < low || value + direction * step > high) direction = -direction;
      value = clamp(value + direction * step);
    }
    position.push(Math.round(value)); directions.push(direction);
  }
  Object.assign(cursor, {x: position[0], y: position[1], dx: directions[0], dy: directions[1]});
  return [...position, Math.min(frame[2], area[2]), Math.min(frame[3], area[3])];
}
