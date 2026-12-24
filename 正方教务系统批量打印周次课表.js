// ==UserScript==
// @name         正方教务系统批量打印周次课表
// @version      1.3
// @description  在"学生课表查询（按周次）"(/kbcx/xskbcxZccx_cxXskbcxIndex.html)页面增加批量打印所有周次的功能；确认框优先使用页面自带的 Bootbox，不可用时回退原生 confirm；周标题改为“第N周（日期）”；打印 iframe 的 load 监听先绑定再写内容；批量异常时恢复原周次与按钮；打印时一周一页，并处理无课周与跨节合并单元格造成的空白页
// @author       短臂猿-Short_Arm_Ape
// @homepage     https://github.com/Short-Arm-Ape/ZFsoft-TIISP-Print-Student-Schedule-by-Week
// @match        *://*/jwglxt/kbcx/xskbcxZccx_cxXskbcxIndex.html*
// @icon         https://cloud.zfsoft.com:6143/jwglxt/logo/favicon.ico
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // 每周等待 #myTab 更新（searchResult 同步查询返回之后）的上限；confirm 时长提示与 waitForTableUpdate 共用
    const WEEK_WAIT_TIMEOUT_MS = 3000;

    initBatchPrintOnTimetablePage();

    // 课表页面初始化：添加批量打印按钮，绑定事件
    function initBatchPrintOnTimetablePage() {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', setupBatchPrintUI);
        } else {
            setupBatchPrintUI();
        }
        window.addEventListener('load', setupBatchPrintUI);
    }

    let setupTries = 0;
    function setupBatchPrintUI() {
        if (document.getElementById('batchPrintBtn')) return;

        const zsLi = document.getElementById('zsli');
        if (!zsLi) {
            // 没有 #zsli 时别无限轮询：最多等 60 秒
            if (++setupTries < 120) setTimeout(setupBatchPrintUI, 500);
            else console.warn('批量打印：等待 #zsli 超时，停止注入按钮');
            return;
        }

        const batchBtn = document.createElement('button');
        batchBtn.type = 'button';  // 禁止提交表单行为，避免被导向至系统维护页
        batchBtn.id = 'batchPrintBtn';
        batchBtn.className = 'btn btn-primary btn-sm';
        batchBtn.style.marginLeft = '10px';
        batchBtn.style.verticalAlign = 'middle';
        batchBtn.innerHTML = '<span class="glyphicon glyphicon-print"></span> 批量打印所有周次';
        batchBtn.onclick = confirmRun;

        zsLi.appendChild(batchBtn);
    }

    // 确认开始
    function confirmRun() {
        const totalWeeks = document.querySelectorAll('#zs option').length;
        const perWeekWaitSec = Math.round(WEEK_WAIT_TIMEOUT_MS / 1000);
        const waitUpperBoundSec = totalWeeks * perWeekWaitSec;
        // 不能说成“最长耗时”：3 秒只是 searchResult() 之后等待 #myTab 更新的上限，
        // searchResult() 本身的同步查询耗时要另计（这台机器上可能远大于 0.2 秒，甚至卡住）。
        const lines = [
            `将开始批量打印 ${totalWeeks} 个周次的课表。`,
            `等待时间最长预计 ${waitUpperBoundSec} 秒（每个周次最多等待 ${perWeekWaitSec} 秒让表格刷新；课表查询本身的耗时另计，总耗时取决于教务系统响应速度）。`,
            '点击确定后，脚本会自动遍历周次并收集数据，最后打开打印预览。',
            '在此过程中，请勿进行任何操作，包括调整页面缩放和窗口大小等。'
        ];
        const messageHtml = lines.join('<br>');
        const messageText = lines.join('\n');
        const start = () => batchPrintAllWeeks();

        // 原生 confirm 在部分环境会被静默拦掉：页面处在 sandbox iframe（缺 allow-modals）、
        // 用户勾过“阻止此页显示更多对话框”，或浏览器策略禁止脚本对话框。页面已加载 Bootbox
        //（$.confirm），改用页内确认框；它不依赖原生对话框，功能不可用时再退回 confirm。
        const jq = window.jQuery;
        if (jq && typeof jq.confirm === 'function') {
            try {
                jq.confirm(messageHtml, function (ok) {
                    if (ok) start();
                });
                return;
            } catch (e) {
                console.warn('批量打印：页内确认框调用失败，回退原生 confirm', e);
            }
        }
        if (confirm(messageText)) start();
    }

    function formatWeekLabel(week) {
        const text = String(week && week.text != null ? week.text : '').trim();
        if (!text) return '第' + (week && week.value != null ? week.value : '') + '周';
        if (/^第.*周$/.test(text)) return text;
        // 有的学校 #zs 的选项文本是 “1(2026-09-01至2026-09-06)”，不能直接拼成 “第1(…)周”
        const m = text.match(/^(\d+)\s*(?:[（(](.+?)[）)])?$/);
        if (m) return '第' + m[1] + '周' + (m[2] ? '（' + m[2] + '）' : '');
        return '第' + text + '周';
    }

    async function batchPrintAllWeeks() {
        const btn = document.getElementById('batchPrintBtn');
        if (!btn) return;

        if (btn.disabled) return;
        btn.disabled = true;
        btn.innerHTML = '正在生成打印预览...';

        const $zs = $('#zs');
        const originalWeekVal = $zs.val();

        const weekOptions = $('#zs option').map(function () {
            return {
                value: $(this).val(),
                text: $(this).text().trim()
            };
        }).get();

        if (weekOptions.length === 0) {
            alert('未找到周次信息');
            btn.disabled = false;
            btn.innerHTML = '<span class="glyphicon glyphicon-print"></span> 批量打印所有周次';
            return;
        }

        const $printContainer = $('<div id="batchPrintContainer" style="display:none;"></div>');
        $('body').append($printContainer);

        let lastTableHtml = $('#myTab').html();

        try {
            for (let i = 0; i < weekOptions.length; i++) {
                const week = weekOptions[i];
                btn.innerHTML = `正在获取第 ${i + 1}/${weekOptions.length} 周...`;

                $zs.val(week.value).trigger('chosen:updated');

                if (typeof window.searchResult === 'function') {
                    window.searchResult();
                } else {
                    $('#to-search').first().click();
                }

                try {
                    await waitForTableUpdate(lastTableHtml);
                } catch (e) {
                    console.warn(`第${week.text}周加载超时，仍尝试采集当前表格`);
                }
                lastTableHtml = $('#myTab').html();

                const $weekDiv = $('<div class="print-week-block"></div>');
                $weekDiv.append($('<h3 style="text-align:center; margin:8px 0; font-size:18px;"></h3>').text(formatWeekLabel(week)));

                if (isTimetableEmpty()) {
                    // 无课周页面会把表格隐藏并只留“今天无课”提示，旧逻辑会把上一周的
                    // 表格克隆进本周里；这里改为明确输出无课提示，不复制上一周数据。
                    $weekDiv.append('<p style="text-align:center; margin:30px 0;">本周无课</p>');
                } else {
                    $weekDiv.append($('#myTab').clone(true));
                }

                if (i > 0) {
                    $weekDiv.css('page-break-before', 'always');
                }

                $printContainer.append($weekDiv);
            }
        } finally {
            // 出错也要恢复下拉框与按钮，别把页面留在禁用状态
            $zs.val(originalWeekVal).trigger('chosen:updated');
            if (typeof window.searchResult === 'function') {
                window.searchResult();
            } else {
                $('#to-search').first().click();
            }

            btn.disabled = false;
            btn.innerHTML = '<span class="glyphicon glyphicon-print"></span> 批量打印所有周次';
        }

        printCollectedWeeks($printContainer);
        $printContainer.empty();
    }

    function waitForTableUpdate(oldHtml) {
        return new Promise((resolve, reject) => {
            const maxChecks = Math.ceil(WEEK_WAIT_TIMEOUT_MS / 200);
            let checks = 0;
            const interval = setInterval(() => {
                const $tab = $('#myTab');
                const currentHtml = $tab.html();
                // 有课周看表格内容是否更新；无课周页面会隐藏表格，需要直接结束等待，
                // 否则每次无课周都要白等 3 秒，且后面的采集逻辑分不清“无课”和超时。
                if (currentHtml !== oldHtml || !$tab.is(':visible')) {
                    clearInterval(interval);
                    resolve();
                } else if (++checks >= maxChecks) {
                    clearInterval(interval);
                    reject('更新超时');
                }
            }, 200);// 即超过200*15=3000ms后判定超时
        });
    }

    function isTimetableEmpty() {
        const $tab = $('#myTab');
        return $tab.length === 0 || !$tab.is(':visible') || $tab.find('tbody tr').length <= 1;
    }

    function printCollectedWeeks($container) {
        const $iframe = $('<iframe style="position:absolute; width:0; height:0; border:0;"></iframe>');
        $('body').append($iframe);
        const iframe = $iframe[0];
        const iframeDoc = iframe.contentWindow.document;

        // 先绑 load 再 write/close：close 后若 load 同步触发也能抓到，不会漏掉打印
        $iframe.on('load', function () {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
            setTimeout(() => $iframe.remove(), 1000);
        });

        iframeDoc.open();
        // 获取学年和学期显示文本
        const xnmText = $('#xnm option:selected').text() || '未知';
        const xqmText = $('#xqm option:selected').text() || '未知';
        const pageTitle = xnmText + '学年' + '第' + xqmText + '学期课表';
        iframeDoc.write('<!DOCTYPE html><html><head><title>' + pageTitle + '</title>');

        copyStylesToIframe(iframeDoc);

        iframeDoc.write(`
            <style>
                /* 设置横向打印 */
                @page {
                size: landscape;
                }
                /* 修复原页面样式导致打印高度限制的问题 */
                html, body {
                    height: auto !important;
                    overflow: visible !important;
                    width: auto !important;
                }
                table {
                    page-break-inside: auto !important;
                }
                @media print {
                    /* 全局强制保留背景色 */
                    * {
                        -webkit-print-color-adjust: exact !important;
                        print-color-adjust: exact !important;
                    }
                    body { background: white; }
                    /* 每周次单独一页由块上的 page-break-before 控制；块尾不要再强制分页，
                       否则最后一周末尾会多出一页空白。 */
                    /* 隐藏固定列干扰元素 */
                    .fsttd, .fixleft, .fixtop { display: none !important; }
                    /* 表格边框优化 */
                    .weui-table { border-collapse: collapse; width: 100%; }
                    .weui-table td, .weui-table th { border: 1px solid #000; }
                    /* 12 节课表的行高原本来自 .weui-table 的 line-height:32px，整表约 1243px，
                       超过 A4 横向可打印高度；跨 8 节的 rowspan 单元格会让浏览器把整组行推到
                       下一页，标题页就只剩表头和大片空白。打印时压紧行高/字号并允许行内分页，
                       让一周课表稳定落在一页内。 */
                    .weui-table {
                        line-height: 16px !important;
                        font-size: 12px !important;
                    }
                    .weui-table td, .weui-table th {
                        height: auto !important;
                        padding: 0 !important;
                        font-size: 12px !important;
                    }
                    .weui-table .lesson { height: auto !important; }
                    .weui-table .lesson p {
                        line-height: 15px !important;
                        font-size: 12px !important;
                        padding: 0 2px !important;
                        margin: 0 !important;
                    }
                    tr, td { break-inside: auto !important; page-break-inside: auto !important; }
                }
            </style>
        `);
        iframeDoc.write('</head><body>');
        iframeDoc.write($container.html());
        iframeDoc.write('</body></html>');
        iframeDoc.close();
    }

    function copyStylesToIframe(iframeDoc) {
        const links = document.querySelectorAll('link[rel="stylesheet"]');
        links.forEach(link => {
            try {
                const href = link.href;
                if (href) {
                    iframeDoc.write(`<link rel="stylesheet" type="text/css" href="${href}">`);
                }
            } catch (e) {
                console.warn('复制样式失败', e);
            }
        });

        const styles = document.querySelectorAll('style');
        styles.forEach(style => {
            iframeDoc.write(`<style>${style.innerHTML}</style>`);
        });
    }

    if (typeof $ === 'undefined') {
        console.error('此脚本依赖jQuery，但页面未加载。');
        return;
    }
})();
