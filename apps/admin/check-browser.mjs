// Optional test adapter: invoked only from our isolated PG fixture; never selects a live service.
import assert from 'node:assert/strict';
export async function checkBrowser(base,credential){
 const u=new URL(base);assert.equal(u.hostname,'127.0.0.1');assert.equal(u.protocol,'http:');
 const {chromium}=await import(process.env.OPS_BROWSER_MODULE);const browser=await chromium.launch({headless:true,executablePath:process.env.OPS_BROWSER_BIN||'/usr/bin/chromium',args:['--disable-dev-shm-usage']});
 let page;try{
  page=await browser.newPage({viewport:{width:1200,height:920}});page.setDefaultTimeout(7000);const js=[];page.on('pageerror',e=>js.push(e.message));
  await page.goto(base+'/admin/');await page.getByLabel('员工标识').fill('all');await page.getByLabel('运营凭据').fill(credential);await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.getByText('分类与专题',{exact:true}).waitFor();await page.getByRole('row').filter({hasText:'通识'}).getByRole('button',{name:'选中'}).click();
  await page.getByRole('button',{name:'通识草稿'}).click();await page.getByRole('button',{name:'逐行预检'}).click();await page.getByRole('region',{name:'逐题明细'}).waitFor();assert.equal(await page.locator('article').count(),5);
  const chooseTopic=async label=>page.getByRole('row').filter({hasText:label}).getByRole('button',{name:'选中'}).click();
  await chooseTopic('春节');await page.getByRole('button',{name:'春节草稿'}).click();await page.getByRole('button',{name:'保存新草稿'}).click();await page.getByText('草稿已保存；尚未发布。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'申请发布',exact:true}).click();await page.getByLabel('变更理由').fill('春节题组运营验收');await page.getByLabel('事实或资料依据').fill('核对五题原始来源、专题版本与事实');await page.getByRole('button',{name:'提交等待复核'}).click();await page.getByText('已提交复核，尚未生效。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'复核',exact:true}).click();const row=page.getByRole('row').filter({hasText:'spring'}).filter({hasText:'pending'});await row.getByRole('button',{name:'详情'}).click();
  await page.getByRole('button',{name:'核对固定草稿'}).click();await page.getByRole('region',{name:'逐题明细'}).locator('article').first().waitFor();assert.equal(await page.getByRole('region',{name:'逐题明细'}).locator('article').count(),5);await page.getByLabel('复核说明').fill('逐题核对版本、四选项与署名来源');await page.getByRole('button',{name:'确认通过'}).click();
  await page.getByText('复核已确认。',{exact:true}).waitFor();await page.getByRole('button',{name:'内容',exact:true}).click();await chooseTopic('春节');await page.getByRole('button',{name:'申请撤回',exact:true}).waitFor();
  if(process.env.OPS_BROWSER_SCREENSHOT)await page.screenshot({path:process.env.OPS_BROWSER_SCREENSHOT});
  await page.getByRole('button',{name:'反馈',exact:true}).click();await page.getByText('字体希望大一点。',{exact:true}).waitFor();await page.getByRole('button',{name:'统计',exact:true}).click();await page.getByText('业务实数',{exact:true}).waitFor();
  await page.getByRole('button',{name:'广告',exact:true}).click();await page.getByText('未配置真实平台资格',{exact:true}).waitFor();await page.getByText('未核验 / 未取得本应用授权报告，不能当作零收入',{exact:true}).waitFor();
  await page.getByRole('switch').click();await page.getByLabel('广告单元').fill('synthetic-browser-unit');await page.getByLabel('获准应用/广告授权引用').fill('synthetic-browser-original');await page.getByLabel('理由').fill('隔离广告审核测试');await page.getByLabel('授权证据').fill('非真实授权；测试版本');await page.getByRole('button',{name:'提交待复核'}).click();await page.getByText('申请已登记，尚未生效。',{exact:true}).waitFor();
  await page.getByLabel('复核意见').fill('确认隔离策略，不表示真实广告');await page.getByRole('button',{name:'确认通过',exact:true}).click();await page.getByText('当前平台授权缺失、已失效或与本应用/环境/单元/引用不符；申请未生效',{exact:true}).waitFor();await page.getByText('运营策略关闭',{exact:true}).waitFor();if(process.env.BG_REPAIR_ARTIFACT_DIR)await page.screenshot({path:process.env.BG_REPAIR_ARTIFACT_DIR+'/A2-03-admin-blocked.png'});await page.getByRole('button',{name:'紧急关闭',exact:true}).click();await page.getByText('运营策略关闭',{exact:true}).waitFor();
  await page.getByRole('button',{name:'退出',exact:true}).click();await page.getByText('员工登录',{exact:true}).waitFor();assert.deepEqual(js,[]);
 }catch(e){console.error('OPS_BROWSER_STATE',await page?.locator('body').innerText().catch(()=>''));throw e;}finally{await browser.close();}
}
