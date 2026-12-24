sap.ui.define(["sap/base/strings/formatMessage", "sap/m/Button", "sap/m/HBox", "sap/m/Label", "sap/m/Text", "sap/m/VBox"], (formatMessage, Button, HBox, Label, Text, VBox) => {
	"use strict";

	/** So many are named; the window shows the rest. */
	const NAMED = 5;

	/** Says which company codes a page shows, with the button to change them. `page` is the name base/companyPages.js keeps the choice under. */
	const CompanySelection = VBox.extend("lease.ui.base.CompanySelection", {
		metadata: { properties: { page: "string" }, events: { change: {} } },
		renderer: { apiVersion: 2 },

		init() {
			VBox.prototype.init?.call(this);
			this._text = new Text();
			const button = new Button({ text: "{i18n>changeCompanies}", type: "Transparent", press: () => this.fireChange() });
			const label = new Label({ text: "{i18n>field_companyCodes}" });
			button.addAriaLabelledBy(button).addAriaLabelledBy(label);
			this.addItem(label);
			this.addItem(new HBox({ alignItems: "Center", columnGap: "0.25rem", items: [this._text, button] }));
			this.bindProperty("visible", { path: "session>/companyCodes", formatter: (companyCodes) => companyCodes?.length > 1 });
		},

		setPage(page) {
			this.setProperty("page", page);
			this._text.bindProperty("text", { parts: [`session>/selection/${page}`, "session>/companyCodes", "i18n>allCompanyCodes", "i18n>moreCompanies"], formatter: CompanySelection.describe });
			return this;
		}
	});

	/** The choice in words: "1000, 2000". */
	CompanySelection.describe = (chosen, companyCodes, all, more) => {
		if (!chosen) return "–";
		if (!Array.isArray(chosen)) return all;
		const codes = (companyCodes ?? []).filter(({ id }) => chosen.includes(id)).map(({ code }) => code);
		return codes.length > NAMED + 1 ? formatMessage(more, [codes.slice(0, NAMED).join(", "), codes.length - NAMED]) : codes.join(", ") || "–";
	};
	return CompanySelection;
});
