sap.ui.define(["sap/m/Input"], (Input) => {
	"use strict";

	/** A field whose value only comes from a search dialog. Clicking it, F4 and Space open the dialog; nothing can be typed. */
	return Input.extend("lease.ui.base.LookupInput", {
		renderer: { apiVersion: 2 },
		init(...args) {
			Input.prototype.init.apply(this, args);
			this.setShowValueHelp(true);
		},
		getValueHelpOnly() { return true; }
	});
});
