sap.ui.define(["lease/ui/model/formatter"], (formatter) => {
	"use strict";

	/** The list with the rest of a kind of action items, and its filters where a status says the same. Approvals have a page. Returned work is in several lists, so it has none. */
	const MORE = {
		accept: ["offers", { offerStatus: "approved" }], convert: ["offers", { offerStatus: "accepted" }], sign: ["contracts"], submit: ["contracts", { contractStatus: "draft" }], activate: ["contracts"],
		permit: ["permits"], export: ["journals", { erpStatus: "rejected" }]
	};
	/** How the date of an item reads. */
	const DATES = { approve: "validUntil", returned: "", accept: "validUntil", permit: "permit" };

	/** Action items and notifications, on Home and behind the bell. Texts of the fragment WorkItems, and what opens a record. */
	return {
		/** Every item gets the kind it is listed under, because its texts depend on it. */
		withKind: (kinds) => kinds.map((k) => ({ ...k, items: k.items.map((item) => ({ ...item, kind: k.kind })) })),

		workTitle(kind, total) { return kind ? this.getText("listTitle", [this.getText(`work_${kind}`), total]) : ""; },
		hasMore(items, total, kind) { return Boolean(items) && total > items.length && (kind === "approve" || Object.hasOwn(MORE, kind)); },

		/** The document of an item, for example "LC-1000-00012, Renewal". */
		workDocument(resource, code, versionNo, changeKind) {
			if (!code) return "";
			if (resource === "offers") return this.getText("offerSubtitle", [code, versionNo]);
			return changeKind ? `${code}, ${this.getText(`enum_changeKind_${changeKind}`)}` : code;
		},
		workDate(kind, dueOn) {
			if (!dueOn || DATES[kind] === "") return "";
			const isOver = dueOn < formatter.today();
			return this.getText(!DATES[kind] ? "workFrom" : isOver ? "expiredOn" : "expiresOn", [formatter.date(dueOn)]);
		},
		workState(kind, dueOn) { return DATES[kind] && dueOn && dueOn < formatter.today() ? "Error" : "None"; },

		onWorkItem(event) {
			const item = event.getSource().getBindingContext("work").getObject();
			this.beforeLeave();
			this.openDocument(item);
		},
		onMoreWork(event) {
			const kind = event.getSource().getBindingContext("work").getProperty("kind");
			this.beforeLeave();
			// The number beside the link counts all company codes.
			this.confirmLeave(() => (kind === "approve" ? this.getRouter().navTo("approvals") : this.openAll(...MORE[kind])));
		},
		/** Closes what lies over the page. */
		beforeLeave() {}
	};
});
