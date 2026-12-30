package com.actionanand.cardnest.app.sms

import org.junit.Assert.*
import org.junit.Test

class SmsTransactionParserTest {
  // Fixed, artificial clock for deterministic tests; all account identifiers below are synthetic.
  private val received = 1792454400000L

  private fun parse(text: String) = requireNotNull(SmsTransactionParser.parse(text, received))

  @Test fun hdfcSpecificationExamplesAreRecognizedWithLfAndCrlf() {
    val receipt = java.time.Instant.parse("2026-12-01T05:00:00Z").toEpochMilli()
    val examples = listOf(
      listOf("248.00", "*ABCD@axl", "123456789012", "28-11", 24800L, "*ABCD@axl", "2026-11-28"),
      listOf("120.00", "*6789@fbpe", "234567890123", "22-11", 12000L, "*6789@fbpe", "2026-11-22"),
      listOf("2345.70", "NA", "345678901234", "20-11", 234570L, null, "2026-11-20"),
    )
    for (newline in listOf("\n", "\r\n")) for (example in examples) {
      val text = listOf("Txn Rs.${example[0]}", "On HDFC Bank Card 8472", "At ${example[1]} ",
        "by UPI ${example[2]}", "On ${example[3]}", "Not You?",
        "Call 18000000000/SMS BLOCK CC 8472 to 7000000000").joinToString(newline)
      val result = requireNotNull(SmsTransactionParser.parse(text, receipt)) { text }
      assertEquals(SmsTransactionParser.Kind.PURCHASE, result.kind)
      assertEquals(example[4], result.amountMinor)
      assertEquals("8472", result.cardDigits)
      assertEquals("HDFC", result.issuer)
      assertEquals(example[5], result.merchant)
      assertEquals(example[2], result.reference)
      assertEquals(example[6], result.eventDate)
      assertEquals("UPI", result.paymentChannel)
      assertNull(result.accountDigits)
      assertNull(result.cardNetwork)
    }
    val previousYear = java.time.Instant.parse("2025-11-25T03:45:00Z").toEpochMilli()
    val historical = "Txn Rs.120.00\nOn HDFC Bank Card 8472\nAt *6789@fbpe\nby UPI 234567890123\nOn 20-11\nNot You?"
    assertEquals("2025-11-20", requireNotNull(SmsTransactionParser.parse(historical, previousYear)).eventDate)
    assertNull(SmsTransactionParser.parse("Your OTP for HDFC Bank Card 8472 is 123456. Not You? Call 18000000000", receipt))
    assertNull(SmsTransactionParser.parse("Txn Rs.120.00 failed On HDFC Bank Card 8472 At *6789@fbpe by UPI 234567890123 On 20-11", receipt))
  }

  @Test fun hdfcUpiCardAlertsUseReceiptYearAndRemainReviewable() {
    val receipt = java.time.Instant.parse("2026-12-01T10:00:00Z").toEpochMilli()
    for (merchant in listOf("*DEMO@axl", "*7788@fbpe", "*2-02@jiopay", "NA")) {
      val text = "Txn Rs.284.00\nOn HDFC Bank Card 4827\nAt $merchant\nby UPI 123456789012\nOn 28-11\nNot You?\nCall 1800000000"
      val result = requireNotNull(SmsTransactionParser.parse(text, receipt))
      assertEquals(SmsTransactionParser.Kind.PURCHASE, result.kind)
      assertEquals(28400L, result.amountMinor)
      assertEquals("4827", result.cardDigits)
      assertEquals("2026-11-28", result.eventDate)
      assertEquals("123456789012", result.reference)
      assertEquals("UPI", result.paymentChannel)
      assertFalse(result.dateFallback)
      assertTrue(result.requiresReview)
      assertEquals(if (merchant == "NA") null else merchant, result.merchant)
    }
    assertNull(SmsTransactionParser.parse("Txn Rs.284.00 On HDFC Bank Card 4827 At *DEMO@axl by UPI 123456789012 On 31-11", receipt))
  }

  @Test fun hdfcPartialDatesUseReceiptYearAndTimeWithoutYearRollover() {
    fun message(date: String) = "Txn Rs.248.00\r\nOn HDFC Bank Card 8472\r\nAt *ABCD@axl\r\nby UPI 123456789012\r\nOn $date\r\nNot You?"
    val januaryReceipt = java.time.Instant.parse("2026-01-02T09:00:00Z").toEpochMilli()
    val boundary = requireNotNull(SmsTransactionParser.parse(message("31-12"), januaryReceipt))
    assertEquals("2026-12-31", boundary.eventDate)
    assertEquals("14:30", boundary.eventTime)
    assertFalse(boundary.eventTimeExplicit)
    assertTrue(boundary.eventTimeFromReceipt)
    val queued = SmsQueue.json(boundary, "7")
    assertFalse(queued.getBoolean("eventTimeExplicit"))
    assertTrue(queued.getBoolean("eventTimeFromReceipt"))
    assertEquals("UPI", queued.getString("paymentChannel"))
    val leapReceipt = java.time.Instant.parse("2024-03-01T10:00:00Z").toEpochMilli()
    assertEquals("2024-02-29", requireNotNull(SmsTransactionParser.parse(message("29-02"), leapReceipt)).eventDate)
    assertNull(SmsTransactionParser.parse(message("29-02"), januaryReceipt))
    val complete = requireNotNull(SmsTransactionParser.parse(message("28-11-2025 09:18:30"), januaryReceipt))
    assertEquals("2025-11-28", complete.eventDate)
    assertEquals("09:18:30", complete.eventTime)
    assertTrue(complete.eventTimeExplicit)
    assertFalse(complete.eventTimeFromReceipt)
  }

  @Test fun pluxeeWhitespaceFixtureKeepsPurchaseAndBalance() {
    val message = "Rs. 1250.00 spent from Pluxee  Meal wallet, card no.xx8472 on 1-12-2026 10:32:57 at MILKBASKET  . Avl bal Rs.5432.10. Not you call 18000000000"
    val result = parse(message)
    assertEquals(SmsTransactionParser.Kind.PLUXEE_PURCHASE, result.kind)
    assertEquals(125000L, result.amountMinor)
    assertEquals(543210L, result.reportedBalanceMinor)
    assertEquals("8472", result.cardDigits)
    assertEquals("2026-12-01", result.eventDate)
    assertEquals("10:32:57", result.eventTime)
    assertEquals("MILKBASKET", result.merchant)
  }

  @Test fun pluxeeTopupIsDynamicAndBalanceIsEvidence() {
    val a = parse("Your Pluxee Card has been successfully credited with Rs.7350 towards Meal Wallet on Fri Sep 25 2026 04:29:15. Your current Meal Wallet balance is Rs.7360.84.")
    assertEquals(SmsTransactionParser.Kind.PLUXEE_TOPUP, a.kind)
    assertEquals(735000L, a.amountMinor)
    assertEquals(736084L, a.reportedBalanceMinor)
    assertEquals("2026-09-25", a.eventDate)
    assertEquals(null, a.cardDigits)
    assertTrue(a.requiresReview)
  }

  @Test fun pluxeeTopupSeparatesEventAmountFromTheReportedPostEventBalance() {
    val a = parse("Your Pluxee Card has been successfully credited with Rs.8800 towards Meal Wallet on Fri Oct 23 2026 05:17:27. Your current Meal Wallet balance is Rs.9737.24.")
    assertEquals(SmsTransactionParser.Kind.PLUXEE_TOPUP, a.kind)
    assertEquals(880000L, a.amountMinor)
    assertEquals(973724L, a.reportedBalanceMinor)
    assertEquals("2026-10-23", a.eventDate)
    assertEquals("05:17:27", a.eventTime)
    assertEquals("2026-10-22T23:47:27Z", a.eventAt)
    assertEquals("AFTER", a.balancePosition)
    assertEquals("Pluxee", a.issuer)
    assertEquals(null, SmsTransactionParser.parse("Your Pluxee Meal Wallet balance is Rs.9737.24.", received))
  }

  @Test fun pluxeeTopupSynonymsStayDistinctFromPurchases() {
    for (verb in listOf("credited", "received", "loaded", "recharged", "topped up")) {
      val topup = parse("Sodexo Meal Wallet $verb Rs.120.00 on 23-Oct-2026 05:17. Current balance is Rs.500.00")
      assertEquals(SmsTransactionParser.Kind.PLUXEE_TOPUP, topup.kind)
      assertEquals(12000L, topup.amountMinor)
      assertEquals(50000L, topup.reportedBalanceMinor)
      assertEquals("AFTER", topup.balancePosition)
    }
    for (verb in listOf("spent", "debited")) for (balance in listOf("Avl bal", "Available balance", "current Meal Wallet balance is")) {
      val purchase = parse("Pluxee Meal Wallet $verb Rs.25.00 on 23-Oct-2026 05:18. $balance Rs.475.00")
      assertEquals(SmsTransactionParser.Kind.PLUXEE_PURCHASE, purchase.kind)
      assertEquals(2500L, purchase.amountMinor)
      assertEquals(47500L, purchase.reportedBalanceMinor)
    }
    assertNull(SmsTransactionParser.parse("Sodexo current balance is Rs.500.00", received))
    assertNull(SmsTransactionParser.parse("Pluxee loaded Rs.120 and Rs.130. Available balance Rs.500", received))
  }

  @Test fun pluxeePurchaseHasAmountNotAvailableBalance() {
    val a = parse("Rs. 586.89 spent from Pluxee Meal wallet, card no.xx1111 on 7-10-2026 22:52:3 at FICTIONAL MARKET. Avl bal Rs.4929.44.")
    assertEquals(SmsTransactionParser.Kind.PLUXEE_PURCHASE, a.kind)
    assertEquals(58689L, a.amountMinor)
    assertEquals(492944L, a.reportedBalanceMinor)
    assertEquals("1111", a.cardDigits)
    assertEquals("2026-10-07", a.eventDate)
  }

  @Test fun pluxeeServiceFeeIsASeparateDebitAndPhysicalSmsIdentityIsStable() {
    val fee = parse("Rs. 2.00 deducted from your Pluxee Card xxxx2846 towards ONLINE CONVENIENCE FEE. Pluxee")
    assertEquals(SmsTransactionParser.Kind.PLUXEE_FEE, fee.kind)
    assertEquals(200L, fee.amountMinor)
    assertEquals("2846", fee.cardDigits)
    assertEquals("ONLINE CONVENIENCE FEE", fee.merchant)
    assertEquals("Pluxee", fee.issuer)
    val physicalId = SmsTransactionParser.smsIdentity("installation-a", "701", 123, "body")
    assertEquals(physicalId, SmsTransactionParser.smsIdentity("installation-a", "701", 123, "body"))
    assertNotEquals(physicalId, SmsTransactionParser.smsIdentity("installation-a", "702", 123, "body"))
    assertNotEquals(physicalId, SmsTransactionParser.smsIdentity("installation-b", "701", 123, "body"))
    assertNotEquals(physicalId, SmsTransactionParser.smsIdentity("installation-a", "701", 123, "other"))
    assertNotEquals(physicalId, SmsTransactionParser.smsIdentity("installation-a", "701", 124, "body"))
  }

  @Test fun idfcFirstAvblLimitIsNotMistakenForTheTransactionAmount() {
    val result = parse("Transaction Successful! INR 195.96 spent on your IDFC FIRST Bank Credit Card ending XX7482 at DEMO DIGITAL SERVICES on 06 NOV 2026 at 12:52 AM Avbl Limit: INR 76432.18 If not done by you, call 1800000000 for dispute or to block your card SMS CCBLOCK 7482 to 000000")
    assertEquals(SmsTransactionParser.Kind.PURCHASE, result.kind)
    assertEquals(19596L, result.amountMinor)
    assertEquals("7482", result.cardDigits)
    assertEquals("DEMO DIGITAL SERVICES", result.merchant)
    assertEquals("2026-11-06", result.eventDate)
    assertEquals("00:52", result.eventTime)
    assertEquals(7643218L, result.availableLimitMinor)
    assertEquals("IDFC FIRST", result.issuer)
  }

  @Test fun idbiAccountCreditsAndDebitsKeepTheirDirection() {
    val credit = parse("Dear Customer, Acct XX582 is credited with Rs 7260.00 on 07-Nov-26 from DEMO CUSTOMER. UPI:782345610987 Avl Bal Rs 9470.90-IDBI Bank")
    val debit = parse("IDBI Bank Acct XX582 debited for Rs 7253.00 on 07-Nov-26; Bal Rs 2217.90 CheQ Credit Card credited. UPI:109876543210. To Block UPI send SMS UPIBLOCK <Mob. No> to 07799000000 or call 1800000000-IDBI Bank")
    assertEquals(SmsTransactionParser.Kind.BANK_CREDIT, credit.kind)
    assertEquals(726000L, credit.amountMinor)
    assertEquals("582", credit.accountDigits)
    assertEquals("CREDIT", credit.direction)
    assertEquals(947090L, credit.reportedBalanceMinor)
    assertEquals("782345610987", credit.reference)
    assertEquals("IDBI Bank", credit.issuer)
    assertEquals(SmsTransactionParser.Kind.PAYMENT_INITIATED, debit.kind)
    assertEquals(725300L, debit.amountMinor)
    assertEquals("582", debit.accountDigits)
    assertEquals("DEBIT", debit.direction)
    assertEquals("CARD_REPAYMENT", debit.purposeHint)
    assertEquals(221790L, debit.reportedBalanceMinor)
    assertEquals("109876543210", debit.reference)
    assertEquals("IDBI Bank", debit.issuer)
  }

  @Test fun cheqCardPaymentNoticeRemainsAnInitiatedSettlementCandidate() {
    val result = parse("Payment of INR 678.90 has been received on your IDFC FIRST Bank Credit Card XX4321 through CheQ.")
    assertEquals(SmsTransactionParser.Kind.PAYMENT_INITIATED, result.kind)
    assertEquals(67890L, result.amountMinor)
    assertEquals("4321", result.cardDigits)
  }

  @Test fun confirmedCardPaymentNeverBecomesCardPurchase() {
    val a = parse("Payment of Rs 4350 has been received on your ICICI Bank Credit Card XX2222 through Bharat Bill Payment System on 17-OCT-26.")
    assertEquals(SmsTransactionParser.Kind.CARD_PAYMENT_RECEIVED, a.kind)
    assertEquals(435000L, a.amountMinor)
    assertEquals("2222", a.cardDigits)
  }

  @Test fun bankDebitViaCheqIsNotConfirmedCardReceipt() {
    val a = parse("ICICI Bank Acct XX987 debited for Rs 4246.20 on 20-Sep-26; CheQ credited. UPI:123456783333.")
    assertEquals(SmsTransactionParser.Kind.PAYMENT_INITIATED, a.kind)
    assertEquals(424620L, a.amountMinor)
    assertEquals("987", a.accountDigits)
    assertEquals("123456783333", a.reference)
  }

  @Test fun yesBankAndIndusIndIssuersAreRecognized() {
    val yes = parse("Yes Bank Acct XX987 debited for Rs 100 on 20-Sep-26")
    assertEquals("Yes Bank", yes.issuer)
    assertEquals("987", yes.accountDigits)
    val indus = parse("IndusInd Bank Account XX007 credited with Rs 100 on 20-Sep-26")
    assertEquals("IndusInd Bank", indus.issuer)
    assertEquals("007", indus.accountDigits)
  }

  @Test fun rupayCreditCardMerchantPaymentIsCardPurchase() {
    val a = parse("PNB Credit Card 3333 debited with Rs.471.82 [CODE:WZ9999] at DEMO TELECOM on 18-10-2026 00:09 through UPI: 234567890123 Avl limit Rs. 42886.")
    assertEquals(SmsTransactionParser.Kind.PURCHASE, a.kind)
    assertEquals("3333", a.cardDigits)
    assertEquals(47182L, a.amountMinor)
    assertEquals("234567890123", a.reference)
  }

  @Test fun amexFiveDigitsAreExtracted() {
    val a = parse("Alert: You've spent INR 1,359.70 on your AMEX card ** 51234 at DEMO INSURANCE on 17 October 2026 at 02:20 PM IST.")
    assertEquals(SmsTransactionParser.Kind.PURCHASE, a.kind)
    assertEquals("51234", a.cardDigits)
    assertEquals("2026-10-17", a.eventDate)
    assertEquals(135970L, a.amountMinor)
  }

  @Test fun cashbackIsActualCardCreditNotOffer() {
    val a = parse("Congratulations! Cashback of INR 117 has been credited to your Axis Bank Ace Credit Card XX4444 towards your last month spends - Axis Bank")
    assertEquals(SmsTransactionParser.Kind.CASHBACK, a.kind)
    assertEquals(11700L, a.amountMinor)
    assertEquals("4444", a.cardDigits)
    assertNull(SmsTransactionParser.parse("You can earn cashback offer up to Rs.500 on your next purchase.", received))
  }

  @Test fun refundsKeepAmountAndCard() {
    val a = parse("Refund Successful!Rs 1955.00 from DEMO MERCHANT is credited to HDFC Bank Pixel Play credit card xx5555 on 07/08/26 12:08.")
    assertEquals(SmsTransactionParser.Kind.REFUND, a.kind)
    assertEquals(195500L, a.amountMinor)
    assertEquals("5555", a.cardDigits)
    assertEquals("2026-08-07", a.eventDate)
  }

  @Test fun merchantAndFundingDebitsAreNotFastagWalletEvents() {
    val au = parse("INR 293.91 spent at CRED_FASTAG on AU Bank Credit Card x1234 10-11-2026 12:25:58 AM. Not you? Call 18000000000 or SMS PBLOCK 1234 to 5670000")
    assertEquals(SmsTransactionParser.Kind.PURCHASE, au.kind)
    assertEquals("AU Bank", au.issuer)
    assertEquals("1234", au.cardDigits)
    assertEquals("CRED_FASTAG", au.merchant)
    assertEquals(29391L, au.amountMinor)
    assertEquals("2026-11-10", au.eventDate)
    assertEquals("00:25:58", au.eventTime)
    assertEquals("Asia/Kolkata", au.timeZone)
    assertTrue(au.eventTimeExplicit)
    val bank = parse("HDFC Bank A/c XX1234 is debited INR 293.91 towards NETC FASTag recharge on 10-11-2026")
    assertEquals(SmsTransactionParser.Kind.BANK_DEBIT, bank.kind)
    assertEquals(29391L, bank.amountMinor)
    val credit = parse("FASTag Alert Rs.300 added to HDFC Bank NETC FASTag 99900000000001 on 2026-11-10 00:26:02.0. Activate Auto-Recharge: https://example.invalid/recharge HDFC Bank")
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOPUP, credit.kind)
    assertEquals("HDFC Bank", credit.issuer)
    assertEquals("99900000000001", credit.fastagId)
    assertEquals(30000L, credit.amountMinor)
    assertEquals("2026-11-10", credit.eventDate)
    assertEquals("00:26:02", credit.eventTime)
    assertNull(credit.cardDigits)
    assertNull(credit.accountDigits)
    assertNull(SmsTransactionParser.parse("Annual Pass Trip! Vehicle TN00ZZ0001 crossed Krishnagiri Plaza on 2026-11-10 11:12:57.0 Remaining Trips: 199 Not you? Call 18000000000 -HDFC Bank FASTag!", received))
  }

  @Test fun pixelPurchasesHaveProductButNoVerifiedSuffix() {
    val fixtures = listOf(
      listOf("726.82", "MYJIO", "11/11/26", "09:43", "2026-11-11", "pixel-a"),
      listOf("480.82", "MYJIO", "11/11/26", "09:50", "2026-11-11", "pixel-b"),
      listOf("458.00", "RELIANCE RETAIL LIMITE", "15/11/26", "18:57", "2026-11-15", "pixel-c"),
    )
    val identities = fixtures.mapIndexed { index, (amount, shop, date, time, iso) ->
      val product = if (index == 1) "pixel card" else "PIXEL Card"
      val message = "Rs $amount used on HDFC Bank $product at $shop on $date $time.Not You? SMS BLOCKPCC 4321 to 8000000000 or https://example.invalid/" + fixtures[index][5]
      val sms = parse(message)
      assertEquals(SmsTransactionParser.Kind.PURCHASE, sms.kind)
      assertEquals("HDFC", sms.issuer)
      assertEquals("PIXEL Card", sms.cardProduct)
      assertEquals(amount.replace(".", "").toLong(), sms.amountMinor)
      assertEquals(shop, sms.merchant)
      assertEquals(iso, sms.eventDate)
      assertEquals(time, sms.eventTime)
      assertTrue(sms.eventTimeExplicit)
      assertNull(sms.cardDigits)
      assertNull(sms.accountDigits)
      assertNull(SmsTransactionParser.parse("Transaction cancelled. $message", received))
      sms.fingerprint
    }
    assertEquals(3, identities.toSet().size)
  }

  @Test fun rblDateOnlyPurchasesSeparateAvailableLimitAndSupportAmountAndCardSyntax() {
    val samples = listOf(
      "INR591.00 spent at SWIGGY INSTAMART on RBL Bank credit card (5678) on 16-11-2026.AVL limit- INR52,910.64. Not you? Call 02000000000",
      "INR394.00 spent at RAZ*SWIGGY INSTAMART on RBL Bank credit card (5678) on 15-11-2026.AVL limit- INR53,491.64. Not you? Call 02000000000"
    )
    val first = parse(samples[0])
    val second = parse(samples[1])
    for (parsed in listOf(first, second)) {
      assertEquals(SmsTransactionParser.Kind.PURCHASE, parsed.kind)
      assertEquals("RBL Bank", parsed.issuer)
      assertEquals("5678", parsed.cardDigits)
      assertFalse(parsed.dateFallback)
      assertFalse(parsed.eventTimeExplicit)
      assertFalse(parsed.eventTimeFromReceipt)
    }
    assertEquals(listOf(59100L, 39400L), listOf(first.amountMinor, second.amountMinor))
    assertEquals(listOf(5291064L, 5349164L), listOf(first.availableLimitMinor, second.availableLimitMinor))
    assertEquals(listOf("SWIGGY INSTAMART", "RAZ*SWIGGY INSTAMART"), listOf(first.merchant, second.merchant))
    assertEquals(listOf("2026-11-16", "2026-11-15"), listOf(first.eventDate, second.eventDate))
    for (amount in listOf("INR 591.00", "Rs.591.00", "Rs 591.00", "₹591.00"))
      for (card in listOf("x5678", "ending 5678", "ending in 5678")) {
        val sms = parse(samples[0].replace("INR591.00", amount).replace("(5678)", card)
          .replace("AVL limit- INR52,910.64", "Available limit INR 1,52,910.64"))
        assertEquals("5678", sms.cardDigits)
        assertEquals(59100L, sms.amountMinor)
        assertEquals(15291064L, sms.availableLimitMinor)
      }
  }

  @Test fun fastagWalletCreditsKeepTheirOwnAccountIdentity() {
    val examples = listOf(
      "FASTag Alert Rs.300 added to HDFC Bank NETC FASTag account 99900000000001 on 2026-11-10 00:26:02.0." to "00:26:02",
      "HDFC Bank NETC FASTag ID 99900000000001 credited with INR 300.00 on 2026-11-10 12:30:00." to "12:30"
    )
    for ((message, time) in examples) {
      val sms = parse(message)
      assertEquals(SmsTransactionParser.Kind.FASTAG_TOPUP, sms.kind)
      assertEquals(30000L, sms.amountMinor)
      assertEquals("HDFC Bank", sms.issuer)
      assertEquals("99900000000001", sms.fastagId)
      assertEquals("2026-11-10", sms.eventDate)
      assertEquals(time, sms.eventTime)
      assertTrue(sms.eventTimeExplicit)
      assertNull(sms.cardDigits)
      assertNull(sms.accountDigits)
      assertNull(sms.counterpartyAccountDigits)
    }
  }

  @Test fun tollsCanNameAWalletAccountOrCardWithoutImplyingBankOrCardFunding() {
    val account = parse("Toll Paid! Rs.76.00 debited from HDFC Bank FASTag A/c 99900000000001 at Synthetic Toll Plaza on 2026-11-10 12:31:00.")
    val card = parse("HDFC Bank NETC FASTag card 99900000000002 was debited INR 45.00 at Fictional Toll Plaza on 2026-11-10 12:32:00. Wallet Balance: INR 100.00")
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOLL, account.kind)
    assertEquals("Synthetic Toll Plaza", account.merchant)
    assertEquals("99900000000001", account.fastagId)
    assertEquals(7600L, account.amountMinor)
    assertNull(account.accountDigits)
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOLL, card.kind)
    assertEquals("Fictional Toll Plaza", card.merchant)
    assertEquals("99900000000002", card.fastagId)
    assertEquals(4500L, card.amountMinor)
    assertEquals(10000L, card.reportedBalanceMinor)
    assertNull(card.cardDigits)
    val bank = parse("HDFC Bank A/c XX1234 is debited INR 293.91 towards NETC FASTag account 99900000000001 recharge on 10-11-2026.")
    assertEquals(SmsTransactionParser.Kind.BANK_DEBIT, bank.kind)
    assertEquals("234", bank.accountDigits)
    assertNull(bank.fastagId)
  }

  @Test fun failedCancelledAndPromotionalFastagAlertsAreNotFinancialEvents() {
    val messages = listOf(
      "Failed: FASTag Alert Rs.300 added to HDFC Bank NETC FASTag account 99900000000001.",
      "FASTag recharge order has been cancelled. Rs.300 added to HDFC Bank FASTag account 99900000000001.",
      "HDFC Bank FASTag wallet can be recharged with INR 300 to get a special reward.",
      "Get INR 300 credited to your HDFC Bank FASTag wallet.",
      "Recharge reminder: HDFC Bank FASTag wallet needs INR 300. Recharge before your next trip.",
      "Annual Pass Trip! Vehicle TN00ZZ0001 crossed Synthetic Toll Plaza on 2026-11-10 11:12:57.0 Remaining Trips: 0 - HDFC Bank FASTag!"
    )
    for (message in messages)
      assertNull(SmsTransactionParser.parse(message, received))
  }

  @Test fun completedRechargeWordingKeepsPrimaryFundingEvidence() {
    for (word in listOf("with", "for", "by")) {
      val sms = parse("HDFC Bank NETC FASTag wallet successfully recharged $word Rs.300 on 2026-11-10 12:30:00.")
      assertEquals(SmsTransactionParser.Kind.FASTAG_TOPUP, sms.kind)
      assertEquals(30000L, sms.amountMinor)
    }
    val bank = parse("Your HDFC Bank A/c XX1234 debited. INR 300 credited to HDFC Bank NETC FASTag account 99900000000001 on 2026-11-10 12:30:00.")
    assertEquals(SmsTransactionParser.Kind.BANK_DEBIT, bank.kind)
    assertEquals(30000L, bank.amountMinor)
    assertEquals("234", bank.accountDigits)
    assertNull(bank.fastagId)
    val card = parse("AU Bank Credit Card x1234 debited. INR 300 credited to NETC FASTag account 99900000000001 on 2026-11-10 12:30:00.")
    assertEquals(SmsTransactionParser.Kind.PURCHASE, card.kind)
    assertEquals(30000L, card.amountMinor)
    assertEquals("1234", card.cardDigits)
    assertNull(card.fastagId)
    for (message in listOf(
      "Recharge now to have INR 300 added to your HDFC Bank FASTag wallet before your next trip.",
      "Recharge now to get your HDFC Bank FASTag wallet credited with Rs.300.",
      "You will have INR 300 credited to your HDFC Bank FASTag wallet."
    )) {
      assertNull(SmsTransactionParser.parse(message, received))
    }
  }

  @Test fun fastagTollIsNotWalletBalance() {
    val a = parse("Toll Paid! Rs.76.0 for KA01AB1234 At Sample Plaza On 2026-08-07 13:57:10 Wallet Bal: Rs.830.00 HDFC Bank")
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOLL, a.kind)
    assertEquals(7600L, a.amountMinor)
    assertEquals(83000L, a.reportedBalanceMinor)
    assertEquals("KA01AB1234", a.vehicleNumber)
  }

  @Test fun fastagTopupsExtractIdAndEventTimeWithoutTreatingAutoRechargeAsEnabled() {
    val topup = parse("FASTag Alert Rs.1000 added to HDFC Bank NETC FASTag 19000098765432 on 2026-08-06 21:54:59.0. Activate Auto-Recharge: https://example.invalid/auto-recharge/1")
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOPUP, topup.kind)
    assertEquals(100000L, topup.amountMinor)
    assertEquals("19000098765432", topup.fastagId)
    assertEquals("HDFC Bank", topup.issuer)
    assertEquals("2026-08-06", topup.eventDate)
    assertEquals("21:54:59", topup.eventTime)
    assertNull(topup.vehicleNumber)
  }

  @Test fun fastagPrivateTollExtractsMerchantVehicleTimeAndInformationalBalance() {
    val toll = parse("Paid: Rs.90 At: Nexus Shantiniketan On: 2026-09-11 16:45:21 Vehicle KA05MN4826 Via HDFC Bank NETC FASTag Bal: Rs 350.00 Reload: https://example.invalid/toll/e")
    assertEquals(SmsTransactionParser.Kind.FASTAG_TOLL, toll.kind)
    assertEquals(9000L, toll.amountMinor)
    assertEquals("Nexus Shantiniketan", toll.merchant)
    assertEquals("KA05MN4826", toll.vehicleNumber)
    assertEquals("2026-09-11", toll.eventDate)
    assertEquals("16:45:21", toll.eventTime)
    assertEquals(35000L, toll.reportedBalanceMinor)
    assertEquals("HDFC Bank", toll.issuer)
  }

  @Test fun statementsNeverBecomePurchases() {
    val a = parse("Your statement for Axis Bank Credit Card no. XX6666 is generated. Due on: 01-08-26 Total amt: INR Dr. 1623.28 Min amt due: INR Dr. 100.00")
    assertEquals(SmsTransactionParser.Kind.STATEMENT, a.kind)
    assertEquals(162328L, a.amountMinor)
  }

  @Test fun loanRemindersAndRealDebitsDiffer() {
    val reminder = parse("EMI of Rs 17266 for ICICI Bank Personal Loan XX7777 is due on 10-Aug-26. Maintain funds.")
    val payment = parse("ICICI Bank Acc XX987 debited Rs. 17,380.00 on 10-Aug-26 InfoBIL*Auto Loan.Avl Bal Rs. 19,357.07.")
    assertEquals(SmsTransactionParser.Kind.LOAN_REMINDER, reminder.kind)
    assertEquals(SmsTransactionParser.Kind.LOAN_DEBIT, payment.kind)
    assertEquals(1738000L, payment.amountMinor)
  }

  @Test fun ecsDebitRequiresLoanReview() {
    val a = parse("Your account 123xxxx9999 has been debited on 05/10/2026 by INR 37,733.25 towards ECS.Available Balance:INR 2,139.19 -StanChart")
    assertEquals(SmsTransactionParser.Kind.LOAN_DEBIT, a.kind)
    assertEquals(3773325L, a.amountMinor)
    assertTrue(a.requiresReview)
  }

  @Test fun maskedAndCompleteBankIdentifiersKeepOnlyMaskedHintAndFinalThreeDigits() {
    val examples = listOf(
      "A/c 432xxxxx765 debited INR 100 on 20-Sep-26" to ("765" to "432•••••765"),
      "A/c 1xxxx7650 debited INR 100 on 20-Sep-26" to ("650" to "1•••••650"),
      "A/c xxxx980 debited INR 100 on 20-Sep-26" to ("980" to "••••980"),
      "A/c xxx007 debited INR 100 on 20-Sep-26" to ("007" to "•••007"),
      "A/c 432123456700 debited INR 100 on 20-Sep-26" to ("700" to "432••••••700"),
    )
    for ((message, expected) in examples) {
      val result = parse(message)
      assertEquals(expected.first, result.accountDigits)
      assertEquals(expected.second, result.accountMask)
      assertFalse(result.accountMask!!.contains(Regex("[0-9]{6,}")))
    }
  }

  @Test fun ignoresOtpAndNonFinancialInactivityAlerts() {
    assertNull(SmsTransactionParser.parse("Your OTP is 4821 for login. Do not share.", received))
    assertNull(SmsTransactionParser.parse("Your credit card ending 8888 has not been used for over 3 months.", received))
  }

  @Test fun rejectsInvalidMoneyAndHugeAmountsSafely() {
    assertNull(SmsTransactionParser.parse("Spent Rs.999999999999999999999999 on Card XX1234", received))
    assertNull(SmsTransactionParser.parse("", received))
  }
}
