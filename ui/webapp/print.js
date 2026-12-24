// Prints or saves a letter page. A file of its own, because the security policy refuses scripts inside pages.
(() => {
	"use strict";
	const bar = document.querySelector(".toolbar");
	const status = bar.querySelector("span");
	const save = document.getElementById("save");
	document.getElementById("print").addEventListener("click", () => window.print());

	/** The PDF of this page: the same address, with the same client and revision. */
	const load = async () => {
		const address = new URL(window.location.href);
		address.searchParams.set("format", "pdf");
		const response = await fetch(address);
		if (!response.ok) throw new Error(String(response.status));
		return response.blob();
	};
	const download = (file) => {
		const link = document.createElement("a");
		link.href = URL.createObjectURL(file);
		link.download = bar.dataset.name;
		link.click();
		setTimeout(() => URL.revokeObjectURL(link.href), 60000);
	};

	save.addEventListener("click", async () => {
		status.textContent = "";
		save.disabled = true;
		let place = null;
		try {
			// The window opens first: browsers allow it only right after a click. Others download the file under its name.
			if (window.showSaveFilePicker) {
				place = await window.showSaveFilePicker({ suggestedName: bar.dataset.name, types: [{ accept: { "application/pdf": [".pdf"] } }] });
				const file = await load();
				const target = await place.createWritable();
				await target.write(file);
				await target.close();
			} else download(await load());
		} catch (error) {
			// The window has made the file already. An empty one must not look like the document.
			await place?.remove?.().catch(() => {});
			// Closing the window is not a problem.
			if (error.name !== "AbortError" || place) status.textContent = bar.dataset.failed;
		} finally {
			save.disabled = false;
		}
	});
})();
