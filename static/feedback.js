(() => {
    "use strict";

    const form = document.getElementById("feedback-form");
    const typeField = document.getElementById("feedback-type");
    const bugFields = document.getElementById("bug-fields");
    const status = document.getElementById("form-status");

    if (!form || !typeField || !bugFields || !status) return;

    function updateConditionalFields() {
        bugFields.hidden = typeField.value !== "bug";
    }

    typeField.addEventListener("change", updateConditionalFields);
    updateConditionalFields();

    form.addEventListener("submit", (event) => {
        event.preventDefault();

        if (!form.reportValidity()) return;

        const type = typeField.value;
        const title = document.getElementById("feedback-title").value.trim();
        const details = document.getElementById("feedback-details").value.trim();

        if (!title || !details) {
            status.textContent = "Please complete the title and description.";
            return;
        }

        const labels = {
            bug: "bug",
            feature: "enhancement",
            question: "question"
        };

        const sections = [
            "## Description",
            details
        ];

        if (type === "bug") {
            const steps = document.getElementById("feedback-steps").value.trim();
            const expected = document.getElementById("feedback-expected").value.trim();
            if (steps) sections.push("## Steps to reproduce", steps);
            if (expected) sections.push("## Expected behaviour", expected);
        }

        sections.push(
            "## Context",
            "- Project: LandslideGuard",
            "- Page: " + window.location.origin,
            "",
            "Submitted through the LandslideGuard feedback form."
        );

        const issueUrl = new URL(
            "https://github.com/Avanish-rai-jarh/Landslide-ner/issues/new"
        );
        issueUrl.searchParams.set("title", title);
        issueUrl.searchParams.set("body", sections.join("\n\n"));
        issueUrl.searchParams.set("labels", labels[type]);

        status.textContent = "Opening GitHub with your prepared report…";
        window.location.assign(issueUrl.toString());
    });
})();
