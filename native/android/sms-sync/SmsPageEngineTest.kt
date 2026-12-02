package com.actionanand.cardnest.app.sms

import org.junit.Assert.*
import org.junit.Test

class SmsPageEngineTest {
  private fun messages(count: Int) = (1..count).asSequence().map {
    SmsPageEngine.Message(it.toLong(),1792411200000L + it,"Spent INR 12 on AMEX card ** 54321 on 18/10/26 UTR SYNTHREF${1000+it}")
  }
  @Test fun allBoundarySizesAreFullyProcessedWithBoundedPages() {
    for (size in listOf(0,1,199,200,201,400,1001)) {
      var cursor = 0L; var pages = 0; var scanned = 0; var more = true
      val ids = mutableSetOf<Long>()
      while (more) {
        val page = SmsPageEngine.consume(messages(size).filter { it.id > cursor },200,{false},
          { _,id -> ids.add(id); true }, { _,id -> cursor=id })
        scanned += page.scanned; pages++; more=page.more
        assertTrue(page.scanned <= 200)
      }
      assertEquals(size,scanned); assertEquals(size,ids.size)
      assertEquals(size / 200 + 1,pages)
    }
  }
  @Test fun failedStagingNeverAdvancesPastUnreadMessage() {
    var cursor=0L
    try { SmsPageEngine.consume(messages(4),200,{false},{_,id -> id != 3L},{_,id -> cursor=id}); fail() }
    catch (_: IllegalStateException) { assertEquals(2L,cursor) }
    val replay = mutableListOf<Long>()
    SmsPageEngine.consume(messages(4).filter { it.id > cursor },200,{false},{_,id -> replay.add(id); true},{_,id -> cursor=id})
    assertEquals(listOf(3L,4L),replay)
  }
  @Test fun crashBetweenQueueAndCursorReplaysOnlyTheAlreadyStagedRecord() {
    val staged=mutableSetOf<Long>(); var cursor=0L
    try { SmsPageEngine.consume(messages(4),200,{false},{_,id -> staged.add(id); true},{_,id -> if (id == 3L) error("synthetic crash") else cursor=id}) }
    catch (_: IllegalStateException) { }
    SmsPageEngine.consume(messages(4).filter { it.id > cursor },200,{false},{_,id -> staged.add(id); true},{_,id -> cursor=id})
    assertEquals(4,staged.size); assertEquals(4L,cursor)
  }
  @Test fun cancellationLeavesTheNextFinancialMessageUnread() {
    var cursor=0L
    val page=SmsPageEngine.consume(messages(201),200,{cursor == 1L},{_,_ -> true},{_,id -> cursor=id})
    assertTrue(page.cancelled); assertEquals(1L,cursor)
  }
  @Test fun ignoredOtpAdvancesCursorWithoutStagingAnySensitiveData() {
    var staged=false; var cursor=0L
    val page=SmsPageEngine.consume(sequenceOf(SmsPageEngine.Message(7,1,"OTP 123456 for card XX4321")),200,{false},{_,_-> staged=true;true},{_,id->cursor=id})
    assertFalse(staged); assertEquals(7L,cursor); assertEquals(0,page.found)
  }
  @Test fun parserUpgradeRecoversAnOlderSkippedMessageOnlyOnce() {
    val receipt = java.time.Instant.parse("2026-12-01T10:00:00Z").toEpochMilli()
    val message = SmsPageEngine.Message(7, receipt,
      "Txn Rs.248.00\nOn HDFC Bank Card 8472\nAt *ABCD@axl\nby UPI 123456789012\nOn 28-11\nNot You?")
    val oldCursor = receipt + 5L * 86400000
    val since = receipt - 86400000
    assertFalse(SmsPageEngine.requiresHistoryRescan(false, 3, SmsTransactionParser.PARSER_VERSION))
    assertTrue(SmsPageEngine.requiresHistoryRescan(true, 3, SmsTransactionParser.PARSER_VERSION))
    var cursor = if (SmsPageEngine.requiresHistoryRescan(true, 3, SmsTransactionParser.PARSER_VERSION)) since else oldCursor
    val staged = mutableSetOf<Long>()
    val first = SmsPageEngine.consume(sequenceOf(message).filter { it.receivedAt > cursor }, 200, { false },
      { _, id -> staged.add(id); true }, { date, _ -> cursor = date })
    assertEquals(1, first.found)
    assertEquals(setOf(7L), staged)
    assertFalse(SmsPageEngine.requiresHistoryRescan(true, SmsTransactionParser.PARSER_VERSION, SmsTransactionParser.PARSER_VERSION))
    assertEquals(receipt, cursor)
  }
  @Test fun historyIsOptInResumableAndOnlyCompletesAfterItsLastPage() {
    val version = SmsTransactionParser.PARSER_VERSION
    assertFalse(SmsPageEngine.startHistory(false, 0, 0, version))
    assertTrue(SmsPageEngine.startHistory(true, 0, 0, version))
    assertFalse(SmsPageEngine.startHistory(true, 0, version, version))
    assertFalse(SmsPageEngine.scanHistory(true, 0, version, version, true))
    assertTrue(SmsPageEngine.scanHistory(true, 0, version, version, false))
    assertFalse(SmsPageEngine.scanHistory(false, 0, version, version, false))
    assertFalse(SmsPageEngine.historyComplete(true, SmsPageEngine.Progress(1, 1, true, false)))
    assertFalse(SmsPageEngine.historyComplete(true, SmsPageEngine.Progress(1, 1, false, true)))
    assertFalse(SmsPageEngine.historyComplete(false, SmsPageEngine.Progress(0, 0, false, false)))
    assertTrue(SmsPageEngine.historyComplete(true, SmsPageEngine.Progress(0, 0, false, false)))
    assertFalse(SmsPageEngine.startHistory(true, version, 0, version))
  }
  @Test fun nativeConfigurationDefaultsToDisabledAndRequiresExplicitOptIn() {
    assertFalse(SmsPageEngine.rescanEnabled("{}"))
    assertFalse(SmsPageEngine.rescanEnabled("not json"))
    assertFalse(SmsPageEngine.rescanEnabled("""{"plugins":{"CardNestSms":{"rescanOnParserUpgrade":false}}}"""))
    assertTrue(SmsPageEngine.rescanEnabled("""{"plugins":{"CardNestSms":{"rescanOnParserUpgrade":true}}}"""))
  }
}
