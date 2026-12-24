sap.ui.define([], () => {
	"use strict";

	/**
	 * Spaces by floor, the way a building stands: the top floor first, and spaces without a floor last.
	 * `width` is a floor's area in percent of the largest floor.
	 * @param {{ floor: ?string, level: ?number, area: ?string }[]} spaces in the order of their floors and codes
	 */
	return function floors(spaces) {
		const byFloor = new Map();
		for (const space of spaces) {
			const key = `${space.level}|${space.floor}`;
			if (!byFloor.has(key)) byFloor.set(key, { name: space.floor, level: space.level, spaces: [] });
			byFloor.get(key).spaces.push(space);
		}
		// Only for drawing: areas that people read come from the server.
		const rows = [...byFloor.values()].map((row) => ({ ...row, area: row.spaces.reduce((sum, space) => sum + Number(space.area ?? 0), 0) }));
		const largest = Math.max(...rows.map((row) => row.area));
		return rows.sort((a, b) => (b.level ?? -Infinity) - (a.level ?? -Infinity) || 0)
			.map((row) => ({ ...row, width: largest > 0 ? (row.area / largest) * 100 : 100 }));
	};
});
