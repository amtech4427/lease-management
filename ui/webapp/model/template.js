sap.ui.define([], () => {
	"use strict";

	const FIELD = /\{\{\s*([^{}]*?)\s*\}\}/g;

	/** How many letters differ between two names, to guess what a wrong one was meant to be. */
	function distance(a, b) {
		let row = Array.from({ length: b.length + 1 }, (_, i) => i);
		for (let i = 1; i <= a.length; i += 1) {
			const next = [i];
			for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
			row = next;
		}
		return row[b.length];
	}

	return {
		/** A line of a template as pieces of text and fields. `isKnown` is left out for plain text. */
		pieces(line, fields) {
			const out = [];
			let at = 0;
			for (const match of line.matchAll(FIELD)) {
				if (match.index > at) out.push({ text: line.slice(at, match.index) });
				out.push({ text: match[0], isKnown: fields.some(({ name }) => name === match[1]) });
				at = match.index + match[0].length;
			}
			if (at < line.length) out.push({ text: line.slice(at) });
			return out;
		},

		/**
		 * What would go wrong when the template is printed: fields that do not exist, with the one that was probably meant,
		 * and tables in the middle of a line.
		 */
		problems(body, fields) {
			const found = new Map();
			for (const line of body.split("\n")) {
				for (const [written, name] of line.matchAll(FIELD)) {
					if (found.has(written)) continue;
					const field = fields.find((f) => f.name === name);
					if (!field) {
						const [best] = fields.map((f) => ({ name: f.name, far: Math.min(distance(name.toLowerCase(), f.name.toLowerCase()), distance(name.toLowerCase(), f.label.toLowerCase())) })).sort((a, b) => a.far - b.far);
						found.set(written, { kind: "unknown", written, suggestion: best && best.far <= Math.max(2, name.length / 3) ? `{{${best.name}}}` : "" });
					} else if (field.isTable && line.trim() !== written) found.set(written, { kind: "inline", written, suggestion: "" });
				}
			}
			return [...found.values()];
		},

		/** Fields that fit what was typed, by name or label. Those that start with it come first. */
		matching(fields, term) {
			const wanted = term.trim().toLowerCase();
			const rank = ({ name, label }) => {
				const [n, l] = [name.toLowerCase(), label.toLowerCase()];
				if (n.startsWith(wanted) || l.startsWith(wanted)) return 0;
				return n.includes(wanted) || l.includes(wanted) ? 1 : 2;
			};
			return fields.map((field) => ({ field, order: rank(field) })).filter(({ order }) => order < 2).sort((a, b) => a.order - b.order).map(({ field }) => field);
		}
	};
});
