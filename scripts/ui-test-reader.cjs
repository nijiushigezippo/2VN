// Wait for a real page report, not just the start IPC result. Standalone
// mode leaves the editor accessible for the next half of the UI test.
module.exports = async function readPage(page, button) {
  await page.evaluate(() => {
    window.firstReadingPage = null;
    const remove = window.inkscene.onLiveReaderEvent(event=>{
      if (event.kind==='progress' || event.kind==='closed') {
        remove();
        window.firstReadingPage=event;
      }
    });
  });
  await button.click();
  await page.waitForFunction(()=>window.firstReadingPage, null, {timeout:45000});
  const event = await page.evaluate(()=>window.firstReadingPage);
  if (event.kind!=='progress') throw Error(event.error || 'Reader exited before first page');
  const result=await page.evaluate(id=>window.inkscene.liveReaderStop(id),event.sessionId);
  if (!result.ok) throw Error(result.error);
  await page.locator('.live-reader-panel,.story-stage').waitFor({state:'hidden',timeout:18000});
  return event.progress;
};
