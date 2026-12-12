const db = require("../../database");
const mongoose = require("mongoose");
const { getPaymentInfo } = require("./paymentService");
const { setPendingOrder } = require("./pendingOrderService");

const ERROR_CODES = {
  INVALID_AMOUNT: "INVALID_AMOUNT",
  USER_NOT_FOUND: "USER_NOT_FOUND",
  REQUEST_NOT_FOUND_OR_PROCESSED: "REQUEST_NOT_FOUND_OR_PROCESSED",
  TRANSACTION_FAILED: "TRANSACTION_FAILED",
  PAYMENT_CONFIGURATION_MISSING: "PAYMENT_CONFIGURATION_MISSING",
};

async function prepareTopup({ userId, amount }) {
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, code: ERROR_CODES.INVALID_AMOUNT };
  }

  let paymentSettings;
  try {
    paymentSettings = await getPaymentInfo();
  } catch (error) {
    if (error.code === ERROR_CODES.PAYMENT_CONFIGURATION_MISSING) {
      return { ok: false, code: ERROR_CODES.PAYMENT_CONFIGURATION_MISSING };
    }
    throw error;
  }

  await setPendingOrder({
    userId,
    type: "Wallet Top-up",
    amount,
  });

  return {
    ok: true,
    amount,
    accountRef: paymentSettings.accountRef,
    recipientLabel: paymentSettings.recipientLabel,
  };
}

async function approveTopupRequest({ requestId, reviewedBy }) {
  if (!mongoose.Types.ObjectId.isValid(requestId)) {
    return { ok: false, code: ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED };
  }

  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const request = await db.TopupRequest.findOne({
      _id: requestId,
      status: "submitted",
    }).session(session);

    if (!request) {
      await session.abortTransaction();
      session.endSession();
      return { ok: false, code: ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED };
    }

    const user = await db.User.findOneAndUpdate(
      { userId: request.userId },
      { $inc: { balance: request.amount } },
      { returnDocument: "after", upsert: true, session },
    );

    await db.Transaction.create(
      [
        {
          userId: request.userId,
          amount: request.amount,
          type: "IN",
          description: "Wallet Top-up Approved",
        },
      ],
      { session },
    );

    request.status = "approved";
    request.reviewedBy = reviewedBy || null;
    request.reviewedAt = new Date();
    await request.save({ session });

    await session.commitTransaction();
    session.endSession();
    return { ok: true, request, user };
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return { ok: false, code: ERROR_CODES.TRANSACTION_FAILED, error };
  }
}

async function rejectTopupRequest({ requestId, reviewedBy }) {
  if (!mongoose.Types.ObjectId.isValid(requestId)) {
    return { ok: false, code: ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED };
  }

  try {
    const request = await db.TopupRequest.findOneAndUpdate(
      { _id: requestId, status: "submitted" },
      {
        $set: {
          status: "rejected",
          reviewedBy: reviewedBy || null,
          reviewedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    if (!request) {
      return { ok: false, code: ERROR_CODES.REQUEST_NOT_FOUND_OR_PROCESSED };
    }

    return { ok: true, request };
  } catch (error) {
    return { ok: false, code: ERROR_CODES.TRANSACTION_FAILED, error };
  }
}

module.exports = {
  ERROR_CODES,
  prepareTopup,
  approveTopupRequest,
  rejectTopupRequest,
};
