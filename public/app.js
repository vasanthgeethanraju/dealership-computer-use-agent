const REPAIR_ORDERS = [
  { id: "RO-1042", vehicle: "2022 Toyota Camry", mileage: "38,420 miles", status: "In progress" },
  { id: "RO-1043", vehicle: "2023 Honda Civic", mileage: "21,750 miles", status: "Pending" },
  { id: "RO-1044", vehicle: "2021 Ford F-150", mileage: "62,100 miles", status: "In progress" },
  { id: "RO-1045", vehicle: "2024 Hyundai Tucson", mileage: "12,300 miles", status: "Pending" },
];
const storageKey = (orderId) => `autoservice-dms:inspection:${orderId}`;
const listView = document.getElementById("order-list-view");
const detailView = document.getElementById("order-detail-view");
const search = document.getElementById("order-search");
const rows = document.getElementById("order-rows");
const demoMessage = document.getElementById("demo-message");
const form = document.getElementById("inspection-form");
const findingsInput = document.getElementById("inspection-findings");
const errorMessage = document.getElementById("findings-error");
const statusMessage = document.getElementById("status-message");
const savedInspection = document.getElementById("saved-inspection");
const emptyState = document.getElementById("empty-state");
const savedOrderId = document.getElementById("saved-order-id");
const savedFindings = document.getElementById("saved-findings");
let currentOrder = null;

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

function renderOrders() {
  const term = search.value.trim().toLowerCase();
  const matches = REPAIR_ORDERS.filter((order) =>
    order.id.toLowerCase().includes(term) || order.vehicle.toLowerCase().includes(term),
  );
  rows.replaceChildren();
  for (const order of matches) {
    const row = document.createElement("tr");
    for (const [index, text] of [order.id, order.vehicle, order.mileage, order.status].entries()) {
      const cell = document.createElement(index === 0 ? "th" : "td");
      if (index === 0) cell.scope = "row";
      cell.textContent = text;
      row.append(cell);
    }
    const actionCell = document.createElement("td");
    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.textContent = `Open ${order.id}`;
    openButton.addEventListener("click", () => navigate(order.id));
    actionCell.append(openButton);
    row.append(actionCell);
    rows.append(row);
  }
  document.getElementById("no-orders").hidden = matches.length > 0;
}

function renderLocation() {
  const requestedId = new URL(window.location.href).searchParams.get("order");
  currentOrder = REPAIR_ORDERS.find((order) => order.id === requestedId) ?? null;
  listView.hidden = Boolean(currentOrder);
  detailView.hidden = !currentOrder;
  demoMessage.textContent = requestedId && !currentOrder ? "Repair order not found. Choose an order from the list." : "";
  form.reset();
  showError("");
  statusMessage.textContent = "";
  findingsInput.removeAttribute("aria-invalid");
  renderSavedInspection(null);
  if (!currentOrder) {
    renderOrders();
    return;
  }
  document.getElementById("detail-order-id").textContent = currentOrder.id;
  document.getElementById("detail-vehicle").textContent = currentOrder.vehicle;
  document.getElementById("detail-mileage").textContent = currentOrder.mileage;
  document.getElementById("detail-status").textContent = currentOrder.status;

  try {
    const stored = localStorage.getItem(storageKey(currentOrder.id));
    if (stored !== null) {
      const inspection = JSON.parse(stored);
      if (inspection?.repairOrderId !== currentOrder.id ||
          typeof inspection.findings !== "string" || !inspection.findings.trim()) {
        throw new Error("Invalid saved inspection");
      }
      findingsInput.value = inspection.findings;
      renderSavedInspection(inspection);
      statusMessage.textContent = `Saved inspection restored for ${currentOrder.id}.`;
    }
  } catch {
    showError("Unable to restore the saved inspection. Save new findings or use Reset Demo.");
  }
}

function navigate(orderId) {
  const url = new URL(window.location.href);
  if (orderId) url.searchParams.set("order", orderId);
  else url.searchParams.delete("order");
  window.history.pushState(null, "", url);
  renderLocation();
  document.getElementById(orderId ? "inspection-heading" : "orders-heading").focus({ preventScroll: true });
}

search.addEventListener("input", renderOrders);
document.getElementById("back-to-orders").addEventListener("click", () => navigate(null));
window.addEventListener("popstate", renderLocation);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  statusMessage.textContent = "";
  showError("");
  findingsInput.removeAttribute("aria-invalid");
  if (!currentOrder) return;
  // Preserve the exact findings while rejecting empty/whitespace-only input.
  const findings = findingsInput.value;
  if (!findings.trim()) {
    showError("Enter inspection findings before saving.");
    findingsInput.setAttribute("aria-invalid", "true");
    findingsInput.focus();
    return;
  }
  const inspection = { repairOrderId: currentOrder.id, findings };
  try {
    localStorage.setItem(storageKey(currentOrder.id), JSON.stringify(inspection));
  } catch {
    showError("Unable to save. Allow browser storage and try again.");
    return;
  }
  renderSavedInspection(inspection);
  statusMessage.textContent = `Inspection saved successfully for ${currentOrder.id}.`;
});

// Manual testing only. Agent scripts never activate this control.
document.getElementById("reset-demo").addEventListener("click", () => {
  try {
    for (const order of REPAIR_ORDERS) localStorage.removeItem(storageKey(order.id));
  } catch {
    demoMessage.textContent = "Unable to reset. Allow browser storage and try again.";
    return;
  }
  search.value = "";
  navigate(null);
  demoMessage.textContent = "Demo reset. All inspections cleared.";
});

renderLocation();
