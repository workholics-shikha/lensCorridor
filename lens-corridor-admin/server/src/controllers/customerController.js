const Customer = require('../models/Customer');
const AppOrderPlacement = require('../models/AppOrderPlacement');
const { getAssignedStoreId, isManagerUser, resolveObjectId } = require('../utils/accessScope');

const normalizePhone = (value = '') => String(value).replace(/\D/g, '').slice(-10);

const buildCustomerSummary = (customer, summary) => {
  const last = summary?.lastOrder || null;

  return {
    id: customer._id.toString(),
    name: customer.name || 'Customer',
    phone: customer.phone || '',
    email: customer.email || '',
    status: customer.status || 'Active',
    address: {
      street: customer.address?.street || '',
      city: customer.address?.city || '',
      state: customer.address?.state || '',
      pincode: customer.address?.pincode || '',
    },
    dateOfBirth: customer.dateOfBirth || null,
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt,
    orderCount: summary?.orderCount || 0,
    totalSpent: summary?.totalSpent || 0,
    lastOrderDate: last?.createdAt || null,
    lastOrderNumber: last?.orderNumber || '',
    lastPaymentMode: last?.paymentMode || '',
    lastLensType: last?.lensCategory || last?.lensType || last?.powerType || '',
  };
};

const listCustomers = async (req, res) => {
  try {
    const search = String(req.query.search ?? '').trim();
    const normalizedSearchPhone = normalizePhone(search);
    const customerFilter = {};
    const assignedStoreId = getAssignedStoreId(req.user);
    const isManager = isManagerUser(req.user);
    const assignedStoreObjectId = resolveObjectId(assignedStoreId);

    // pagination (default 50, max 200)
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(requestedLimit, 200)
      : 50;

    const managerOrderFilter = assignedStoreObjectId
      ? { store_id: assignedStoreObjectId }
      : { 'meta.store.id': assignedStoreId || '__unassigned__' };

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedPhone = (normalizedSearchPhone || search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      customerFilter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { phone: { $regex: escapedPhone, $options: 'i' } },
        { email: { $regex: escaped, $options: 'i' } },
      ];
    }

    if (isManager) {
      // distinct() returns only phone strings, no heavy documents
      const rawPhones = await AppOrderPlacement.distinct('customer.phone', managerOrderFilter);
      const scopedPhones = [...new Set(rawPhones.map(normalizePhone).filter(Boolean))];

      customerFilter.$and = [
        {
          $or: [
            assignedStoreObjectId ? { store: assignedStoreObjectId } : { _id: null },
            scopedPhones.length ? { phone: { $in: scopedPhones } } : { _id: null },
          ],
        },
      ];
    }

    const [customers, total] = await Promise.all([
      Customer.find(customerFilter)
        .sort({ updatedAt: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Customer.countDocuments(customerFilter),
    ]);

    const phones = [...new Set(
      customers.map((c) => normalizePhone(c.phone)).filter(Boolean)
    )];

    const summaryByPhone = new Map();

    if (phones.length > 0) {
      const match = { 'customer.phone': { $in: phones } };
      if (isManager) Object.assign(match, managerOrderFilter);

      const summaries = await AppOrderPlacement.aggregate([
        { $match: match },
        {
          $project: {
            phone: '$customer.phone',
            createdAt: 1,
            orderNumber: 1,
            totalPayable: { $ifNull: ['$billing.totalPayable', 0] },
            paymentMode: '$billing.paymentMode',
            lensCategory: '$lensSelection.lensCategory',
            lensType: '$lensSelection.lensType',
            powerType: '$lensSelection.powerType',
          },
        },
        { $sort: { createdAt: -1 } },
        {
          $group: {
            _id: '$phone',
            orderCount: { $sum: 1 },
            totalSpent: { $sum: '$totalPayable' },
            lastOrder: {
              $first: {
                createdAt: '$createdAt',
                orderNumber: '$orderNumber',
                paymentMode: '$paymentMode',
                lensCategory: '$lensCategory',
                lensType: '$lensType',
                powerType: '$powerType',
              },
            },
          },
        },
      ]).allowDiskUse(true);

      summaries.forEach((s) => summaryByPhone.set(normalizePhone(s._id), s));
    }

    const items = customers.map((customer) => (
      buildCustomerSummary(customer, summaryByPhone.get(normalizePhone(customer.phone)))
    ));

    res.json({
      success: true,
      count: items.length,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      data: items,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to fetch customers',
    });
  }
};

module.exports = { listCustomers, normalizePhone };
