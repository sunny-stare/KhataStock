const returnForm = document.getElementById('order-return-form');
const returnStatus = document.getElementById('orders-action-msg');
const returnReview = document.getElementById('order-return-review');
let selectedReturn;

document.getElementById('orders').addEventListener('click', function (event) {
  const button = event.target.closest('button');
  if (!button) return;

  if (button.dataset.returnId) {
    get('/api/orders/' + button.dataset.returnId, function (order) {
      if (!order) return;
      selectedReturn = order;
      returnForm.reset();
      returnForm.hidden = false;
      returnReview.hidden = true;
      const title = document.getElementById('order-return-title');
      title.textContent = 'Return order #' + order.id + ' for ' + fmtMoney(order.total);
      document.getElementById('order-return-payment').textContent = {
        cash: 'Record the cash refund after handing payment back to the customer.',
        khata: 'Apply a credit to the customer’s Khata balance.',
        upi: 'The provider test refund is recorded. Confirm how to handle the goods.'
      }[order.paymentMode];
      title.focus();
    });
  }

  if (button.dataset.reviewId) {
    get('/api/sale-returns/' + button.dataset.reviewId, function (record) {
      if (!record) return;
      const draft = record.taxReviewDraft;
      returnReview.textContent = 'Tax review draft for ' + draft.invoiceNumber + ' · ' +
        fmtMoney(record.amountPaise / 100) + ' returned · GST ' +
        (draft.taxPaise == null ? 'unavailable' : fmtMoney(draft.taxPaise / 100)) +
        ' · Line GST evidence ' + draft.lineGstProvenance;
      if (record.specimenUrl) {
        const link = document.createElement('a');
        link.href = registerDocumentUrl('/api/sale-returns/' + Number(record.id) + '/specimen');
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Open printable credit note specimen';
        returnReview.append(' · ', link);
      }
      returnReview.hidden = false;
      returnReview.setAttribute('tabindex', '-1');
      returnReview.focus();
    });
  }
});

document.getElementById('order-return-close').onclick = function () {
  returnForm.hidden = true;
  document.querySelector('[data-return-id="' + Number(selectedReturn.id) + '"]')?.focus();
};

returnForm.onsubmit = function (event) {
  event.preventDefault();
  const submit = returnForm.querySelector('[type=submit]');
  const body = {
    reason: document.getElementById('order-return-reason').value,
    restock: document.getElementById('order-return-stock').value === 'restock'
  };
  submit.disabled = true;
  postOperation('return', '/api/orders/' + selectedReturn.id + '/return', body, function (status, record) {
    submit.disabled = false;
    returnStatus.textContent = status === 201
      ? 'Recorded return for order #' + record.orderId + '.'
      : record.error || 'Return could not be recorded.';
    returnStatus.setAttribute('tabindex', '-1');
    returnStatus.focus();
    if (status === 201) {
      returnForm.hidden = true;
      loadOrders();
      loadProducts();
      loadDashboardSummary();
    }
  });
};

const supplierForm = document.getElementById('supplier-receipt-form');
const receiptLines = document.getElementById('receipt-lines');

function addReceiptLine() {
  const template = document.getElementById('receipt-line-template');
  const line = template.content.firstElementChild.cloneNode(true);
  const select = line.querySelector('select');
  select.append(new Option('Choose a product', ''));
  for (const product of allProducts) select.append(new Option(product.sku + ' · ' + product.name, product.id));
  line.querySelector('.receipt-remove-line').onclick = function () {
    line.remove();
    document.getElementById('receipt-add-line').focus();
  };
  receiptLines.append(line);
  select.focus();
}

document.getElementById('receipt-add-line').onclick = addReceiptLine;
supplierForm.onsubmit = function (event) {
  event.preventDefault();
  const fields = new FormData(supplierForm);
  const body = Object.fromEntries(['supplierCode', 'supplierName', 'invoiceNumber', 'invoiceDate'].map(
    name => [name, fields.get(name)]
  ));
  body.lines = [...receiptLines.children].map(row => ({
    productId: Number(row.querySelector('[name=productId]').value),
    quantity: Number(row.querySelector('[name=quantity]').value),
    unitCostPaise: Math.round(Number(row.querySelector('[name=unitCost]').value) * 100),
    taxPaise: Math.round(Number(row.querySelector('[name=tax]').value) * 100)
  }));
  const result = document.getElementById('supplier-receipt-result');
  const submit = supplierForm.querySelector('[type=submit]');
  submit.disabled = true;
  postOperation('supplier receipt', '/api/supplier-receipts', body, function (status, record) {
    submit.disabled = false;
    result.textContent = status === 201
      ? 'Recorded supplier receipt #' + record.id + ' for ' + fmtMoney(record.totalPaise / 100) + '.'
      : record.error || 'Supplier receipt could not be recorded.';
    result.setAttribute('tabindex', '-1');
    result.focus();
    if (status === 201) {
      supplierForm.reset();
      receiptLines.replaceChildren();
      loadProducts();
      loadDashboardSummary();
    }
  });
};
