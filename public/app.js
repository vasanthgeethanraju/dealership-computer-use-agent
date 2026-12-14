const REPAIR_ORDER_ID = "RO-1042";
const STORAGE_KEY = "autoservice-dms:inspection:RO-1042";
const form = document.getElementById("inspection-form");
const findingsInput = document.getElementById("inspection-findings");
const errorMessage = document.getElementById("findings-error");
const statusMessage = document.getElementById("status-message");
const savedInspection = document.getElementById("saved-inspection");
const emptyState = document.getElementById("empty-state");
const savedOrderId = document.getElementById("saved-order-id");
const savedFindings = document.getElementById("saved-findings");

function showError(message) {
  errorMessage.textContent = message;
  errorMessage.hidden = !message;
}

function renderSavedInspection(inspection) {
  savedInspection.hidden = !inspection;
  emptyState.hidden = Boolean(inspection);
  savedOrderId.textContent = inspection ? inspection.repairOrderId : "";
  savedFindings.textContent = inspection ? inspection.findings : "";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  statusMessage.textContent = "";
  showError("");
  findingsInput.removeAttribute("aria-invalid");
  const findings = findingsInput.value.trim();

  if (!findings) {
    showError("Enter inspection findings before saving.");
    findingsInput.setAttribute("aria-invalid", "true");
    findingsInput.focus();
    return;
  }

  const inspection = { repairOrderId: REPAIR_ORDER_ID, findings };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(inspection));
  } catch {
    showError("Unable to save. Allow browser storage and try again.");
    return;
  }

  renderSavedInspection(inspection);
  statusMessage.textContent = `Inspection saved successfully for ${REPAIR_ORDER_ID}.`;
});

document.getElementById("reset-demo").addEventListener("click", () => {
  statusMessage.textContent = "";
  showError("");
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    showError("Unable to reset. Allow browser storage and try again.");
    return;
  }

  form.reset();
  findingsInput.removeAttribute("aria-invalid");
  renderSavedInspection(null);
  statusMessage.textContent = "Demo reset. No inspection is saved.";
  findingsInput.focus();
});

// Restore only the expected record; browser storage may be missing or invalid.
try {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored !== null) {
    const inspection = JSON.parse(stored);
    if (
      inspection?.repairOrderId !== REPAIR_ORDER_ID ||
      typeof inspection.findings !== "string" ||
      !inspection.findings.trim()
    ) {
      throw new Error("Invalid saved inspection");
    }
    findingsInput.value = inspection.findings;
    renderSavedInspection(inspection);
    statusMessage.textContent = `Saved inspection restored for ${REPAIR_ORDER_ID}.`;
  }
} catch {
  showError("Unable to restore the saved inspection. Save new findings or use Reset Demo.");
}
