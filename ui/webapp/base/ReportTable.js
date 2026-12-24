sap.ui.define(["sap/ui/core/Control"], (Control) => {
	"use strict";

	const SHORT = 14;

	/**
	 * The figures of a report: a plain table whose headings and first column stay in view.
	 * It takes finished texts from model/report.js, so it can show several hundred rows with many columns at once.
	 */
	return Control.extend("lease.ui.base.ReportTable", {
		metadata: {
			properties: {
				/** { heads: [[{ text, colSpan, rowSpan, isNumber }]], rows: [{ kind, cells: [text], links: [{ resource, recordId, href }] }], numbers: [boolean] } */
				content: { type: "object", defaultValue: null },
				description: { type: "string", defaultValue: "" }
			},
			events: { open: { parameters: { resource: { type: "string" }, recordId: { type: "int" } } } }
		},
		/** A plain press stays in the application. With Ctrl the browser opens the address in a new tab. */
		onclick(event) {
			const link = event.target.closest("a[data-record]");
			if (!link || event.ctrlKey || event.metaKey || event.shiftKey) return;
			event.preventDefault();
			this.fireOpen({ resource: link.dataset.resource, recordId: Number(link.dataset.record) });
		},
		renderer: {
			apiVersion: 2,
			render(rm, control) {
				const { heads = [], rows = [], numbers = [] } = control.getContent() ?? {};
				// Tab reaches the box, so the arrow keys can scroll it.
				rm.openStart("div", control).class("leaseReport").attr("tabindex", "0").attr("role", "region").attr("aria-label", control.getDescription()).openEnd();
				rm.openStart("table").openEnd().openStart("thead").openEnd();
				for (const head of heads) {
					rm.openStart("tr").openEnd();
					for (const { text, colSpan = 1, rowSpan = 1, isNumber } of head) {
						rm.openStart("th").attr("scope", colSpan > 1 ? "colgroup" : "col").attr("colspan", colSpan).attr("rowspan", rowSpan);
						if (isNumber) rm.class("leaseNumber");
						rm.openEnd().text(text).close("th");
					}
					rm.close("tr");
				}
				rm.close("thead").openStart("tbody").openEnd();
				for (const { kind, cells, links = [] } of rows) {
					rm.openStart("tr");
					if (kind !== "row") rm.class("leaseSum");
					rm.openEnd();
					cells.forEach((text, i) => {
						const tag = i === 0 && !numbers[0] ? "th" : "td";
						rm.openStart(tag);
						if (tag === "th") rm.attr("scope", "row");
						if (numbers[i]) rm.class("leaseNumber");
						// Codes and dates stay on one line; names may wrap.
						else if (text.length <= SHORT) rm.class("leaseShort");
						rm.openEnd();
						if (links[i]) rm.openStart("a").class("leaseLink").attr("href", links[i].href).attr("data-resource", links[i].resource).attr("data-record", links[i].recordId).openEnd().text(text).close("a");
						else rm.text(text);
						rm.close(tag);
					});
					rm.close("tr");
				}
				rm.close("tbody").close("table").close("div");
			}
		}
	});
});
