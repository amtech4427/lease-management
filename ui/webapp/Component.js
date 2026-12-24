sap.ui.define([
	"sap/ui/core/UIComponent",
	"sap/ui/Device",
	"sap/ui/model/json/JSONModel",
	"lease/ui/base/api",
	"lease/ui/model/assign"
], (UIComponent, Device, JSONModel, api, assign) => {
	"use strict";

	return UIComponent.extend("lease.ui.Component", {
		metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },

		init() {
			UIComponent.prototype.init.call(this);
			// Shared state: brand, signed-in user, permitted company codes, and which of them each page shows (base/companyPages.js).
			this.setModel(new JSONModel({ brand: { name: "" }, user: null, companyCodes: [], areaUnit: "", hasErp: false, selection: {} }), "session");
			// Asks before closing the tab with unsaved changes.
			window.addEventListener("beforeunload", (event) => {
				if (this.hasUnsavedChanges?.()) event.preventDefault();
			});
		},

		/** Loads the signed-in user. Returns false when nobody is signed in. */
		async loadSession() {
			const me = await api.get("api/me", { allowSignedOut: true });
			if (!me) return false;
			api.setCsrfToken(me.csrfToken);
			api.setClient(me.client.code);
			assign(this.getModel("session"), { ...me, csrfToken: undefined });
			return true;
		},

		/** Loads what each record type looks like: fields, columns and sections. The screens are built from it. */
		async loadResources() {
			this.resources = (await api.get("api/resources")).resources;
		},

		getContentDensityClass() {
			return Device.support.touch ? "sapUiSizeCozy" : "sapUiSizeCompact";
		}
	});
});
