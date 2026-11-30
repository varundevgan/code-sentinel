// Open this file with F5 to see length, cyclomatic, and nesting warnings.
// Defaults: 40 lines, complexity 10, depth 4. This function crosses the depth
// and complexity limits. Lower codeSentinel.complexity.maxLines to see the length warning.

function describeOrder(order) {
  if (order) {
    if (order.customer) {
      if (order.customer.address) {
        if (order.customer.address.city) {
          if (order.shipping) {
            if (order.shipping === "express" && order.total > 50) return "rush";
            if (order.shipping === "pickup" || order.paid) return "counter";
            return "ship";
          }
        }
      }
    }
  }
  return "hold";
}

module.exports = { describeOrder };
