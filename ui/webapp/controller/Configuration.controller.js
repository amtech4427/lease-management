sap.ui.define(["lease/ui/base/BaseController", "lease/ui/base/api", "sap/ui/model/json/JSONModel"], (BaseController, api, JSONModel) => {
	"use strict";

	const AREAS = ["enterprise", "leasing", "property", "finance", "access"];

	/** The page behind the gear: everything that is set up once, apart from the daily work. */
	return BaseController.extend("lease.ui.controller.Configuration", {
		onInit() {
			this.setModel(new JSONModel({ areas: [], support: { isOn: null, left: [] } }), "list");
			this.getRouter().getRoute("configuration").attachPatternMatched(() => this.show());
		},

		show() {
			if (!this.canConfigure()) { this.getRouter().navTo("home", {}, true); return; }
			const tile = (key, icon, title) => ({ key, icon: `sap-icon://${icon}`, title, text: this.getText(`configText_${key}`) });
			const items = this.getConfiguration();
			this.getModel("list").setProperty("/areas", AREAS.map((area) => ({
				key: area, title: this.getText(`area_${area}`),
				tiles: items.filter(([, r]) => r.area === area).map(([key, r]) => tile(key, r.icon, this.getText(`res_${key}`)))
			})).filter(({ tiles }) => tiles.length));
			this.showSupport();
		},

		/** Whether the provider's people may come in, for those who manage the users of a client. */
		async showSupport() {
			if (!this.getSession().getProperty("/brand/asksClient") || !this.getResource("users")) return;
			try {
				this.getModel("list").setProperty("/support", await api.get("api/support-access"));
			} catch (error) {
				// Not for those who see only some of the users.
				if (error.status !== 403) this.showError(error);
			}
		},
		supportText(isOn, left) {
			if (isOn === null || isOn === undefined) return "";
			return [this.getText(isOn ? "supportIsOn" : "supportIsOff"), left?.length ? this.getText("supportLeft", [left.map((l) => l.name).join(", ")]) : ""].filter(Boolean).join(" ");
		},

		onTile(event) {
			const { key } = event.getSource().getBindingContext("list").getObject();
			this.getRouter().navTo("list", { resource: key });
		}
	});
});
