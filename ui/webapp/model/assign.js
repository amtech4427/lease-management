sap.ui.define([], () => {
	"use strict";

	/**
	 * Replaces top-level properties of a JSON model and keeps the others.
	 * Never use setData(..., true) for this: it blends arrays, leaving old rows behind new ones.
	 */
	return (model, values) => {
		model.setData({ ...model.getData(), ...values });
	};
});
