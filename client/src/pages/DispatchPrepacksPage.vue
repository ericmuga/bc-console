<template>
  <div class="prepacks-page">
    <header>
      <div><h2>Prepacks</h2>
        <p>Make up numbered packs ahead of the orders (pack sizes from BC “MOQ and Pack Sizes”), print their labels, and scan them during assembly.</p></div>
    </header>
    <Message v-if="error" severity="error" @close="error=''">{{ error }}</Message>

    <section class="card session-bar" aria-live="polite">
      <template v-if="session">
        <div><strong>Prepacking session in progress</strong>
          <div><small>Started {{ new Date(session.StartedAt).toLocaleString() }} · {{ session.GoodPacks }} packs · {{ session.GoodPieces }} pieces<template v-if="session.VoidPacks"> ({{ session.VoidPacks }} voided)</template></small></div></div>
        <output class="timer" aria-label="Session elapsed time">{{ elapsed }}</output>
        <div class="rate"><small>Pieces / hour</small><strong>{{ liveRate ?? '—' }}</strong></div>
        <Button label="End session" icon="pi pi-stop" severity="danger" :loading="sessionBusy" @click="endSession" />
      </template>
      <template v-else>
        <div><strong>No prepacking session</strong><div><small>Start a session before making prepacks so your time and output are measured.</small></div></div>
        <Button label="Start prepacking session" icon="pi pi-play" :loading="sessionBusy" @click="startSession" />
      </template>
    </section>

    <details class="card acc" :open="openSec.make" @toggle="onToggle('make', $event)">
      <summary><i class="pi pi-chevron-right acc-icon" aria-hidden="true"></i><h3>Make prepacks</h3></summary>
      <div class="form-row">
        <label>Company<Select v-model="company" :options="companies" fluid @change="loadAll" /></label>
        <label class="grow">Item<Select v-model="itemNo" :options="items" option-label="label" option-value="ItemNo" filter placeholder="Pack item" fluid :loading="loadingItems" /></label>
        <label>Pack<Select v-model="packType" :options="packOptions" option-label="label" option-value="value" fluid /></label>
        <label>Number of packs<InputNumber v-model="count" :min="1" :max="200" fluid /></label>
        <label>Batch number<InputText v-model="batchNo" maxlength="5" placeholder="optional" fluid /></label>
        <Button label="Make and print labels" icon="pi pi-print" :loading="creating" :disabled="!session || !itemNo || !packType || !count" @click="create" />
      </div>
      <small v-if="selected">{{ selected.Description }} · main pack {{ selected.MainPackSize }}<template v-if="selected.MiniPackSize"> · mini pack {{ selected.MiniPackSize }}</template> · {{ selected.AllowLoose ? 'loose pieces allowed' : 'no loose pieces' }}</small>
      <Message v-if="!loadingItems && !items.length" severity="info">No pack items in BC for {{ company }}. Set them up in BC under MOQ and Pack Sizes.</Message>
    </details>

    <details class="card acc" :open="openSec.stock" @toggle="onToggle('stock', $event)">
      <summary><i class="pi pi-chevron-right acc-icon" aria-hidden="true"></i><h3>Prepacks in stock</h3><small class="acc-meta">{{ stockTotals.Packs }} packs · {{ stockTotals.Pieces }} pcs · {{ fmtTonnes(stockTotals.Kg) }} t</small></summary>
      <div class="form-row stock-actions"><Button label="Export to Excel" icon="pi pi-file-excel" severity="success" outlined size="small" :loading="exportingStock" :disabled="!stock.length" @click="exportStock" /></div>
      <DataTable :value="stock" size="small" striped-rows>
        <Column field="ItemNo" header="Item" /><Column field="Description" header="Description" />
        <Column header="Pack"><template #body="{data}">{{ data.PackType==='mini'?'Mini':'Main' }} · {{ data.PackSize }}</template></Column>
        <Column field="Packs" header="Packs" :footer="String(stockTotals.Packs)" /><Column field="Pieces" header="Pieces" :footer="String(stockTotals.Pieces)" />
        <Column header="Kg / piece"><template #body="{data}">{{ data.KgPerPiece == null ? '—' : Number(data.KgPerPiece) }}</template></Column>
        <Column header="Weight (kg)" :footer="fmtKg(stockTotals.Kg)"><template #body="{data}">{{ fmtKg(data.Kg) }}</template></Column>
        <Column header="Tonnes" :footer="fmtTonnes(stockTotals.Kg)"><template #body="{data}">{{ data.Kg == null ? '—' : fmtTonnes(data.Kg) }}</template></Column>
      </DataTable>
      <small v-if="stockTotals.Missing">{{ stockTotals.Missing }} line(s) have no KG conversion for the piece unit in BC and are left out of the weight total.</small>
    </details>

    <details class="card acc" :open="openSec.applied" @toggle="onToggle('applied', $event)">
      <summary><i class="pi pi-chevron-right acc-icon" aria-hidden="true"></i><h3>Prepacks applied to orders</h3><small class="acc-meta">{{ applied.totals.Prepacks }} prepacks · {{ applied.totals.Orders }} orders</small></summary>
      <div class="form-row">
        <label>Applied from<InputText v-model="appFrom" type="date" /></label>
        <label>To<InputText v-model="appTo" type="date" /></label>
        <label>Search<InputText v-model="appSearch" type="search" placeholder="Order, prepack, item, customer" @keydown.enter.prevent="loadApplied" /></label>
        <Button label="Show" icon="pi pi-search" severity="secondary" :loading="appLoading" @click="loadApplied" />
        <Button label="Export to Excel" icon="pi pi-file-excel" severity="success" outlined :loading="exporting" :disabled="!applied.prepacks.length" @click="exportApplied" />
      </div>
      <div class="totals" aria-live="polite">
        <div><small>Orders</small><strong>{{ applied.totals.Orders }}</strong></div>
        <div><small>Order lines</small><strong>{{ applied.totals.Lines }}</strong></div>
        <div><small>Prepacks</small><strong>{{ applied.totals.Prepacks }}</strong></div>
        <div><small>Pieces</small><strong>{{ applied.totals.Pieces }}</strong></div>
        <div><small>Kg</small><strong>{{ fmtKg(applied.totals.Kg) }}</strong></div>
      </div>
      <small v-if="applied.totals.KgMissing">{{ applied.totals.KgMissing }} prepack(s) have no KG conversion for the piece unit in BC and are left out of the kg totals.</small>
      <div class="view-toggle" role="group" aria-label="Listing view">
        <button type="button" :aria-pressed="appView==='orders'" @click="appView='orders'">By order</button>
        <button type="button" :aria-pressed="appView==='prepacks'" @click="appView='prepacks'">By prepack</button>
      </div>
      <DataTable v-if="appView==='orders'" v-model:expanded-rows="appExpanded" :value="applied.orders" data-key="DispatchOrderId" size="small" striped-rows paginator :rows="15">
        <Column expander header-style="width:3rem" />
        <Column header="#"><template #body="{index}">{{ index + 1 }}</template></Column>
        <Column field="OrderNo" header="Order" sortable />
        <Column header="Customer"><template #body="{data}">{{ data.CustomerNo }} - {{ data.CustomerName }}</template></Column>
        <Column header="Shipment"><template #body="{data}">{{ String(data.ShipmentDate||'').slice(0,10) }}</template></Column>
        <Column field="Lines" header="Lines" /><Column field="Prepacks" header="Prepacks" sortable /><Column field="Pieces" header="Pieces" sortable />
        <Column header="Kg" sort-field="Kg" sortable><template #body="{data}">{{ fmtKg(data.Kg) }}</template></Column>
        <Column header="Prepack numbers"><template #body="{data}"><span class="pp-nos"><button v-for="no in orderPrepackNos(data)" :key="no" type="button" class="link chip-link" :aria-label="`Show prepack ${no}`" @click="openTrace(no)">{{ no }}</button></span></template></Column>
        <template #expansion="{data}">
          <table class="sub-table"><thead><tr><th>#</th><th>Part</th><th>Item</th><th>Ordered</th><th>Prepacks</th><th>Pieces in prepacks</th><th>Loose</th><th>Kg</th><th>Prepack numbers</th></tr></thead>
            <tbody><tr v-for="(l,i) in data.lines" :key="l.LineId">
              <td>{{ i + 1 }}</td><td>{{ l.Part }}</td><td>{{ l.ItemNo }} · {{ l.Description }}</td><td>{{ l.OrderQty }} {{ l.Uom }}</td>
              <td>{{ l.Prepacks }}</td><td>{{ l.Pieces }}</td><td>{{ l.Loose ?? '—' }}</td><td>{{ fmtKg(l.Kg) }}</td>
              <td><button v-for="no in l.PrepackNos" :key="no" type="button" class="link chip-link" @click="openTrace(no)">{{ no }}</button></td>
            </tr></tbody></table>
        </template>
        <template #empty>No prepacks applied to orders in this period.</template>
      </DataTable>
      <DataTable v-else :value="applied.prepacks" size="small" striped-rows paginator :rows="20">
        <Column header="#"><template #body="{index}">{{ index + 1 }}</template></Column>
        <Column header="Prepack" sort-field="PrepackNo" sortable><template #body="{data}"><button type="button" class="link" @click="openTrace(data.PrepackNo)">{{ data.PrepackNo }}</button></template></Column>
        <Column header="Item"><template #body="{data}">{{ data.ItemNo }} · {{ data.Description }}</template></Column>
        <Column header="Pack"><template #body="{data}">{{ data.PackType==='mini'?'Mini':'Main' }} · {{ data.PackSize }}</template></Column>
        <Column header="Kg" sort-field="Kg" sortable><template #body="{data}">{{ fmtKg(data.Kg) }}</template></Column>
        <Column field="OrderNo" header="Order" sortable /><Column field="Part" header="Part" />
        <Column header="Customer"><template #body="{data}">{{ data.CustomerNo }} - {{ data.CustomerName }}</template></Column>
        <Column header="Applied"><template #body="{data}">{{ data.UsedAt ? new Date(data.UsedAt).toLocaleString() : '' }} · {{ data.UsedByName }}</template></Column>
        <template #empty>No prepacks applied to orders in this period.</template>
      </DataTable>
    </details>

    <details class="card acc" :open="openSec.register" @toggle="onToggle('register', $event)">
      <summary><i class="pi pi-chevron-right acc-icon" aria-hidden="true"></i><h3>Prepack register</h3><small class="acc-meta">{{ list.length }} shown</small></summary>
      <div class="form-row">
        <label>Trace a prepack<InputText v-model="traceScan" placeholder="Scan or type PP…" autocomplete="off" @keydown.enter.prevent="openTrace(traceScan)" /></label>
        <label>Status<Select v-model="status" :options="['available','used','void','all']" @change="loadList" /></label>
        <Button label="Print selected labels" icon="pi pi-print" severity="secondary" :disabled="!picked.length" @click="printLabels(picked.map(p=>p.PrepackId))" />
        <Button label="Void prepacks" icon="pi pi-ban" severity="danger" outlined @click="openVoid(picked.filter(p=>p.Status==='available'))" />
      </div>
      <DataTable v-model:selection="picked" :value="list" data-key="PrepackId" size="small" paginator :rows="20" striped-rows>
        <Column selection-mode="multiple" header-style="width:3rem" />
        <Column header="Prepack"><template #body="{data}"><button type="button" class="link" :aria-label="`Show where prepack ${data.PrepackNo} was applied`" @click="openTrace(data.PrepackNo)">{{ data.PrepackNo }}</button></template></Column><Column field="ItemNo" header="Item" /><Column field="Description" header="Description" />
        <Column header="Pack"><template #body="{data}">{{ data.PackType==='mini'?'Mini':'Main' }} · {{ data.PackSize }}</template></Column>
        <Column field="BatchNo" header="Batch" /><Column field="Chiller" header="Chiller" /><Column field="Status" header="Status" />
        <Column header="Used on order line"><template #body="{data}"><span v-if="data.OrderNo">{{ data.OrderNo }}<template v-if="data.Part"> · Part {{ data.Part }}</template><br><small>{{ data.CustomerNo }} - {{ data.CustomerName }}</small></span></template></Column><Column field="CreatedByName" header="Made by" />
        <Column header="Voided"><template #body="{data}"><span v-if="data.Status==='void'">{{ data.VoidReason }} · {{ data.VoidedByName }}<template v-if="data.VoidedAt"> · {{ new Date(data.VoidedAt).toLocaleString() }}</template></span></template></Column>
        <Column header=""><template #body="{data}"><Button v-if="data.Status==='available'" label="Void" size="small" severity="danger" text @click="openVoid([data])" /></template></Column>
      </DataTable>
    </details>

    <details class="card acc" :open="openSec.productivity" @toggle="onToggle('productivity', $event)">
      <summary><i class="pi pi-chevron-right acc-icon" aria-hidden="true"></i><h3>Prepacking productivity</h3></summary>
      <div class="form-row">
        <label>From<InputText v-model="prodFrom" type="date" /></label>
        <label>To<InputText v-model="prodTo" type="date" /></label>
        <Button label="Show" icon="pi pi-search" severity="secondary" :loading="prodLoading" @click="loadProductivity" />
      </div>

      <!-- KPI cards -->
      <div class="kpis" aria-live="polite">
        <div class="kpi kpi-hero"><small>Pieces per hour</small><strong>{{ fmtNum(prodKpi.PiecesPerHour) }}</strong><span>team rate · good pieces ÷ hours in session</span></div>
        <div class="kpi"><small>Packs per hour</small><strong>{{ fmtNum(prodKpi.PacksPerHour) }}</strong></div>
        <div class="kpi"><small>Kg per hour</small><strong>{{ fmtNum(prodKpi.KgPerHour) }}</strong></div>
        <div class="kpi"><small>Good pieces</small><strong>{{ fmtNum(prodKpi.GoodPieces) }}</strong><span>{{ fmtNum(prodKpi.GoodPacks) }} packs · {{ fmtKg(prodKpi.GoodKg) }} kg</span></div>
        <div class="kpi"><small>Hours in session</small><strong>{{ fmtNum(prodKpi.Hours) }}</strong><span>{{ prodKpi.Sessions }} session(s) · {{ prodKpi.Workers }} worker(s)</span></div>
        <div class="kpi" :class="{ 'kpi-warn': prodKpi.VoidRate >= 2 }"><small>Void rate</small><strong>{{ prodKpi.VoidRate == null ? '—' : `${prodKpi.VoidRate}%` }}</strong>
          <span><i v-if="prodKpi.VoidRate >= 2" class="pi pi-exclamation-triangle" aria-hidden="true"></i> {{ prodKpi.VoidPacks }} of {{ prodKpi.Packs }} packs voided</span></div>
      </div>

      <div v-if="productivity.sessions.length" class="charts">
        <!-- Pieces per hour by worker: horizontal bars, ranked, team average marker -->
        <figure class="chart">
          <figcaption>Pieces per hour by worker</figcaption>
          <div class="hbars" role="list">
            <div v-for="w in workerBars" :key="w.UserId" class="hbar-row" role="listitem"
              :aria-label="`${w.UserName}: ${fmtNum(w.PiecesPerHour)} pieces per hour`"
              @mousemove="showTip($event, w.tip)" @mouseleave="tip = null" @focus="showTip($event, w.tip)" @blur="tip = null" tabindex="0">
              <span class="hbar-name">{{ w.UserName }}</span>
              <span class="hbar-track"><span class="hbar" :style="{ width: w.pct + '%' }"></span>
                <span v-if="teamRateMark != null" class="avg-mark" :style="{ left: teamRateMark + '%' }" aria-hidden="true"></span></span>
              <span class="hbar-val">{{ w.PiecesPerHour == null ? '—' : fmtNum(w.PiecesPerHour) }}</span>
            </div>
          </div>
          <small v-if="teamRateMark != null" class="chart-note"><span class="avg-key" aria-hidden="true"></span> Team average {{ fmtNum(prodKpi.PiecesPerHour) }} pieces/hr</small>
        </figure>

        <!-- Daily output: columns of good pieces per day -->
        <figure class="chart">
          <figcaption>Good pieces per day</figcaption>
          <div class="cols-wrap">
            <div class="cols-axis" aria-hidden="true"><span>{{ fmtNum(dailyMax) }}</span><span>{{ fmtNum(Math.round(dailyMax / 2)) }}</span><span>0</span></div>
            <div class="cols" role="list">
              <div v-for="d in dailyBars" :key="d.day" class="col-slot" role="listitem" tabindex="0"
                :aria-label="`${d.label}: ${d.pieces} good pieces`"
                @mousemove="showTip($event, d.tip)" @mouseleave="tip = null" @focus="showTip($event, d.tip)" @blur="tip = null">
                <span class="col" :style="{ height: d.pct + '%' }"></span>
              </div>
            </div>
          </div>
          <div class="cols-x" aria-hidden="true"><span>{{ dailyBars[0]?.label }}</span><span v-if="dailyBars.length > 1">{{ dailyBars[dailyBars.length - 1]?.label }}</span></div>
        </figure>
      </div>
      <div v-if="tip" class="viz-tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }" role="tooltip">
        <strong>{{ tip.title }}</strong><div v-for="r in tip.rows" :key="r[0]"><span>{{ r[0] }}</span><b>{{ r[1] }}</b></div>
      </div>

      <h4>By worker</h4>
      <DataTable :value="productivity.workers" size="small" striped-rows>
        <Column field="UserName" header="Worker" /><Column field="Sessions" header="Sessions" />
        <Column header="Hours"><template #body="{data}">{{ data.Hours.toFixed(2) }}</template></Column>
        <Column field="GoodPacks" header="Packs" /><Column field="GoodPieces" header="Pieces" /><Column field="VoidPacks" header="Voided" />
        <Column header="Packs / hr"><template #body="{data}">{{ data.PacksPerHour ?? '—' }}</template></Column>
        <Column header="Pieces / hr"><template #body="{data}">{{ data.PiecesPerHour ?? '—' }}</template></Column>
        <Column header="Kg / hr"><template #body="{data}">{{ data.KgPerHour ?? '—' }}</template></Column>
        <template #empty>No prepacking sessions in this period.</template>
      </DataTable>
      <h4>Sessions</h4>
      <DataTable :value="productivity.sessions" size="small" striped-rows paginator :rows="10">
        <Column field="UserName" header="Worker" />
        <Column header="Started"><template #body="{data}">{{ new Date(data.StartedAt).toLocaleString() }}</template></Column>
        <Column header="Ended"><template #body="{data}">{{ data.EndedAt ? new Date(data.EndedAt).toLocaleString() : 'Open' }}</template></Column>
        <Column header="Hours"><template #body="{data}">{{ data.Hours.toFixed(2) }}</template></Column>
        <Column field="GoodPacks" header="Packs" /><Column field="GoodPieces" header="Pieces" /><Column field="VoidPacks" header="Voided" />
        <Column header="Packs / hr"><template #body="{data}">{{ data.PacksPerHour ?? '—' }}</template></Column>
        <Column header="Pieces / hr"><template #body="{data}">{{ data.PiecesPerHour ?? '—' }}</template></Column>
        <template #empty>No prepacking sessions in this period.</template>
      </DataTable>
    </details>

    <Dialog v-model:visible="traceOpen" modal :header="trace ? `Prepack ${trace.prepack.PrepackNo}` : 'Prepack'" :style="{ width: '44rem', maxWidth: '96vw' }">
      <p v-if="traceLoading">Loading…</p>
      <template v-else-if="trace">
        <div class="trace-head">
          <div><small>Item</small><strong>{{ trace.prepack.ItemNo }} · {{ trace.prepack.Description }}</strong></div>
          <div><small>Pack</small><strong>{{ trace.prepack.PackType==='mini'?'Mini':'Main' }} · {{ trace.prepack.PackSize }} pcs</strong></div>
          <div><small>Status</small><strong :class="`st-${trace.prepack.Status}`">{{ trace.prepack.Status }}</strong></div>
        </div>
        <h4>Applied to order line</h4>
        <p v-if="!trace.line" class="hint">Not on any order line now{{ trace.prepack.Status==='void' ? ' — voided' : ' — in prepack stock' }}.</p>
        <template v-else>
          <div class="trace-line">
            <div><small>Order</small><strong>{{ trace.line.OrderNo }} · Part {{ trace.line.Part }}</strong></div>
            <div><small>Customer</small><strong>{{ trace.line.CustomerNo }} - {{ trace.line.CustomerName }}</strong></div>
            <div><small>Ordered</small><strong>{{ Number(trace.line.OrderQty) }} {{ trace.line.Uom }}</strong></div>
            <div><small>Assembled</small><strong>{{ trace.line.Pieces ?? '—' }} pcs<template v-if="trace.line.AssembledByName"> · {{ trace.line.AssembledByName }}</template></strong></div>
          </div>
          <p class="hint">Line made up of {{ trace.line.Prepacks.length }} prepack(s) = {{ trace.line.PrepackPieces }} pcs<template v-if="trace.line.LoosePieces != null"> + {{ trace.line.LoosePieces }} loose</template>.</p>
          <table class="trace-table"><thead><tr><th>Prepack</th><th>Pack</th><th>Batch</th><th>Applied</th></tr></thead>
            <tbody><tr v-for="x in trace.line.Prepacks" :key="x.PrepackNo" :class="{ current: x.PrepackNo===trace.prepack.PrepackNo }">
              <td>{{ x.PrepackNo }}</td><td>{{ x.PackType==='mini'?'Mini':'Main' }} · {{ x.PackSize }}</td><td>{{ x.BatchNo || '—' }}</td>
              <td>{{ x.UsedAt ? new Date(x.UsedAt).toLocaleString() : '' }} {{ x.UsedByName }}</td></tr></tbody></table>
        </template>
        <h4>History</h4>
        <table class="trace-table"><thead><tr><th>When</th><th>What</th><th>Order line</th><th>By</th></tr></thead>
          <tbody><tr v-for="(h,i) in trace.history" :key="i">
            <td>{{ h.At ? new Date(h.At).toLocaleString() : '' }}</td>
            <td><strong :class="`ev-${h.Event}`">{{ h.Event }}</strong><br v-if="h.Note"><small v-if="h.Note">{{ h.Note }}</small></td>
            <td><template v-if="h.OrderNo">{{ h.OrderNo }}<template v-if="h.Part"> · Part {{ h.Part }}</template><br><small>{{ h.CustomerName }}</small></template></td>
            <td>{{ h.By }}</td></tr></tbody></table>
      </template>
    </Dialog>

    <Dialog v-model:visible="voidOpen" modal header="Void prepacks" :style="{ width: '34rem', maxWidth: '95vw' }" :closable="!voiding">
      <p class="hint">The prepack number is cancelled for good and its pieces go back to loose stock, ready to be prepacked again. Only prepacks still in stock can be voided — a prepack used on an order must be removed from that order line in assembly first.</p>
      <label class="field">Scan prepack label<InputText v-model="voidScan" placeholder="Scan or type a prepack number (PP…)" autocomplete="off" fluid :disabled="voiding" @keydown.enter.prevent="addVoidScan" /></label>
      <div v-if="voidNos.length" class="chips">
        <Button v-for="no in voidNos" :key="no" :label="no" icon="pi pi-times" icon-pos="right" size="small" severity="secondary" :disabled="voiding" @click="voidNos = voidNos.filter(x => x !== no)" />
      </div>
      <small v-else>No prepacks selected yet.</small>
      <label class="field">Reason<InputText v-model="voidReason" placeholder="e.g. damaged pack, wrong item, label misprint" maxlength="200" fluid :disabled="voiding" /></label>
      <template #footer>
        <Button label="Cancel" severity="secondary" text :disabled="voiding" @click="voidOpen = false" />
        <Button :label="`Void ${voidNos.length || ''} prepack${voidNos.length === 1 ? '' : 's'}`" icon="pi pi-ban" severity="danger" :loading="voiding" :disabled="!voidNos.length || !voidReason.trim()" @click="confirmVoid" />
      </template>
    </Dialog>
  </div>
</template>
<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useToast } from 'primevue/usetoast'
import { dispatchApi } from '@/services/dispatch.js'
import Button from 'primevue/button'
import Select from 'primevue/select'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Message from 'primevue/message'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Dialog from 'primevue/dialog'

const toast = useToast()
const companies = ['FCL', 'CM', 'FLM', 'RMK']
const company = ref('FCL'), items = ref([]), itemNo = ref(null), packType = ref('main'), count = ref(1), batchNo = ref('')
const stock = ref([]), list = ref([]), picked = ref([]), status = ref('available')
const loadingItems = ref(false), creating = ref(false), error = ref('')
const message = e => e?.response?.data?.error || e?.message || String(e)
const selected = computed(() => items.value.find(i => i.ItemNo === itemNo.value))
const packOptions = computed(() => {
  const s = selected.value
  const o = [{ label: s ? `Main pack (${s.MainPackSize})` : 'Main pack', value: 'main' }]
  if (!s || s.MiniPackSize) o.push({ label: s ? `Mini pack (${s.MiniPackSize})` : 'Mini pack', value: 'mini' })
  return o
})

async function loadItems() {
  loadingItems.value = true
  try { items.value = (await dispatchApi.packItems(company.value)).data.map(i => ({ ...i, label: `${i.ItemNo} · ${i.Description || ''}` })) }
  catch (e) { items.value = []; error.value = message(e) } finally { loadingItems.value = false }
}
async function loadStock() { try { stock.value = (await dispatchApi.prepackStock(company.value)).data } catch (e) { error.value = message(e) } }
async function loadList() { try { list.value = (await dispatchApi.prepacks({ company: company.value, status: status.value })).data; picked.value = [] } catch (e) { error.value = message(e) } }
function loadAll() { itemNo.value = null; return Promise.all([loadItems(), loadStock(), loadList(), loadApplied()]) }

async function printLabels(ids) {
  try {
    const res = await dispatchApi.prepackLabels(ids)
    const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }))
    window.open(url, '_blank'); setTimeout(() => URL.revokeObjectURL(url), 60000)
  } catch (e) { error.value = message(e) }
}
async function create() {
  creating.value = true; error.value = ''
  try {
    const made = (await dispatchApi.createPrepacks({ company: company.value, itemNo: itemNo.value, packType: packType.value, count: count.value, batchNo: batchNo.value || undefined })).data
    toast.add({ severity: 'success', summary: `${made.length} prepack(s) made`, detail: `${made[0].PrepackNo}${made.length > 1 ? ' – ' + made[made.length - 1].PrepackNo : ''}`, life: 4000 })
    await printLabels(made.map(p => p.PrepackId))
    await Promise.all([loadStock(), loadList(), loadSession()])
  } catch (e) { error.value = message(e) } finally { creating.value = false }
}
// ── Void (scan or select; serial cancelled, pieces back to loose stock) ──────
const voidOpen = ref(false), voidNos = ref([]), voidScan = ref(''), voidReason = ref(''), voiding = ref(false)
function openVoid(rows = []) {
  voidNos.value = rows.map(p => p.PrepackNo); voidScan.value = ''; voidReason.value = ''; voidOpen.value = true
}
function addVoidScan() {
  const no = voidScan.value.trim(); voidScan.value = ''
  if (!no) return
  // A QR scan reads the prepack number; normalise typed numbers to upper case.
  const v = /^pp\d+$/i.test(no) ? no.toUpperCase() : no
  if (voidNos.value.includes(v)) { toast.add({ severity: 'warn', summary: `${v} is already in the list`, life: 2500 }); return }
  voidNos.value = [...voidNos.value, v]
}
async function confirmVoid() {
  voiding.value = true; error.value = ''
  try {
    const { voided, released } = (await dispatchApi.voidPrepacks({ nos: voidNos.value, reason: voidReason.value })).data
    const back = released.map(r => `${r.Pieces} pcs of ${r.ItemNo}`).join(', ')
    toast.add({ severity: 'success', summary: `${voided.length} prepack(s) voided`, detail: `${voided.map(p => p.PrepackNo).join(', ')} cancelled · back for prepacking: ${back}`, life: 6000 })
    voidOpen.value = false
    await Promise.all([loadStock(), loadList(), loadSession()])
  } catch (e) { toast.add({ severity: 'error', summary: 'Nothing was voided', detail: message(e), life: 6000 }) }
  finally { voiding.value = false }
}
// ── Collapsible sections (open state remembered in this browser) ────────────
const SEC_KEY = 'prepacksPage.sections'
const openSec = ref({ make: true, stock: true, applied: false, register: false, productivity: false, ...(() => { try { return JSON.parse(localStorage.getItem(SEC_KEY) || '{}') } catch { return {} } })() })
function onToggle(key, e) {
  const open = e.target.open
  if (openSec.value[key] === open) return
  openSec.value = { ...openSec.value, [key]: open }
  try { localStorage.setItem(SEC_KEY, JSON.stringify(openSec.value)) } catch { /* storage full or blocked */ }
}
// ── Prepacks applied to orders (both directions, pieces / kg / count) ───────
const appFrom = ref(new Date().toISOString().slice(0, 10)), appTo = ref(new Date().toISOString().slice(0, 10)), appSearch = ref('')
const appView = ref('orders'), appExpanded = ref({}), appLoading = ref(false)
const applied = ref({ prepacks: [], orders: [], totals: { Orders: 0, Lines: 0, Prepacks: 0, Pieces: 0, Kg: 0, KgMissing: 0 } })
const fmtKg = v => v == null ? '—' : Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const stockTotals = computed(() => stock.value.reduce((t, r) => ({
  Packs: t.Packs + (Number(r.Packs) || 0), Pieces: t.Pieces + (Number(r.Pieces) || 0),
  Kg: t.Kg + (r.Kg == null ? 0 : Number(r.Kg)), Missing: t.Missing + (r.Kg == null ? 1 : 0),
}), { Packs: 0, Pieces: 0, Kg: 0, Missing: 0 }))
const fmtTonnes = kg => (Number(kg || 0) / 1000).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const exportingStock = ref(false)
async function exportStock() {
  exportingStock.value = true
  try {
    const XLSX = await import('xlsx')
    const t = stockTotals.value, num = v => v == null ? '' : Number(v)
    const ws = XLSX.utils.aoa_to_sheet([
      [`Prepacks in stock · ${company.value} · ${new Date().toLocaleString()}`], [],
      ['#', 'Item', 'Description', 'Pack', 'Pack size (pcs)', 'Packs', 'Pieces', 'Kg per piece', 'Weight (kg)', 'Tonnes'],
      ...stock.value.map((r, i) => [i + 1, r.ItemNo, r.Description, r.PackType === 'mini' ? 'Mini' : 'Main', r.PackSize, r.Packs, r.Pieces,
        num(r.KgPerPiece), num(r.Kg), r.Kg == null ? '' : Math.round(Number(r.Kg)) / 1000]),
      [], ['Total', '', '', '', '', t.Packs, t.Pieces, '', Math.round(t.Kg * 1000) / 1000, Math.round(t.Kg) / 1000],
      ...(t.Missing ? [[`${t.Missing} line(s) have no KG conversion in BC and are left out of the weight total.`]] : []),
    ])
    ws['!cols'] = [5, 12, 34, 6, 10, 8, 9, 10, 11, 9].map(wch => ({ wch }))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Prepacks in stock')
    XLSX.writeFile(wb, `prepacks-in-stock-${company.value}-${new Date().toISOString().slice(0, 10)}.xlsx`)
  } catch (e) { error.value = message(e) } finally { exportingStock.value = false }
}
const orderPrepackNos = o => o.lines.flatMap(l => l.PrepackNos)
const exporting = ref(false)
async function exportApplied() {
  exporting.value = true
  try {
    const XLSX = await import('xlsx')
    const a = applied.value, t = a.totals
    const day = v => String(v || '').slice(0, 10)
    const kg = v => v == null ? '' : Number(v)
    const wb = XLSX.utils.book_new()
    const sheet = (rows, widths) => { const ws = XLSX.utils.aoa_to_sheet(rows); ws['!cols'] = widths.map(wch => ({ wch })); return ws }
    const title = [[`Prepacks applied to orders · ${company.value} · ${appFrom.value} to ${appTo.value}${appSearch.value ? ` · search "${appSearch.value}"` : ''}`], []]
    const totals = [[], ['Total', '', '', '', t.Lines, t.Prepacks, t.Pieces, t.Kg]]
    XLSX.utils.book_append_sheet(wb, sheet([...title,
      ['#', 'Order', 'Customer No', 'Customer', 'Lines', 'Prepacks', 'Pieces', 'Kg', 'Shipment date', 'Dispatch no', 'Prepack numbers'],
      ...a.orders.map((o, i) => [i + 1, o.OrderNo, o.CustomerNo, o.CustomerName, o.Lines, o.Prepacks, o.Pieces, kg(o.Kg), day(o.ShipmentDate), o.DispatchNo, orderPrepackNos(o).join(', ')]),
      ...totals], [5, 14, 12, 34, 7, 9, 9, 10, 13, 20, 60]), 'Orders')
    let n = 0
    XLSX.utils.book_append_sheet(wb, sheet([...title,
      ['#', 'Order', 'Customer', 'Part', 'Item', 'Description', 'Ordered', 'UoM', 'Prepacks', 'Pieces in prepacks', 'Loose pieces', 'Kg', 'Prepack numbers'],
      ...a.orders.flatMap(o => o.lines.map(l => [++n, o.OrderNo, `${o.CustomerNo} - ${o.CustomerName}`, l.Part, l.ItemNo, l.Description, l.OrderQty, l.Uom, l.Prepacks, l.Pieces, l.Loose ?? '', kg(l.Kg), l.PrepackNos.join(', ')])),
      [], ['Total', '', '', '', '', '', '', '', t.Prepacks, t.Pieces, '', t.Kg]], [5, 14, 34, 6, 12, 30, 9, 6, 9, 10, 8, 10, 60]), 'Order lines')
    XLSX.utils.book_append_sheet(wb, sheet([...title,
      ['#', 'Prepack', 'Item', 'Description', 'Pack', 'Pack size (pcs)', 'Kg per piece', 'Kg', 'Batch', 'Order', 'Part', 'Customer No', 'Customer', 'Applied at', 'Applied by'],
      ...a.prepacks.map((p, i) => [i + 1, p.PrepackNo, p.ItemNo, p.Description, p.PackType === 'mini' ? 'Mini' : 'Main', p.PackSize, kg(p.KgPerPiece), kg(p.Kg), p.BatchNo || '', p.OrderNo, p.Part, p.CustomerNo, p.CustomerName, p.UsedAt ? new Date(p.UsedAt).toLocaleString() : '', p.UsedByName || '']),
      [], ['Total', `${t.Prepacks} prepacks`, '', '', '', t.Pieces, '', t.Kg]], [5, 12, 12, 30, 6, 10, 10, 9, 7, 14, 5, 12, 34, 20, 20]), 'Prepacks')
    XLSX.writeFile(wb, `prepacks-applied-${company.value}-${appFrom.value}_${appTo.value}.xlsx`)
  } catch (e) { error.value = message(e) } finally { exporting.value = false }
}
async function loadApplied() {
  appLoading.value = true
  try { applied.value = (await dispatchApi.appliedPrepacks({ company: company.value, from: appFrom.value, to: appTo.value, search: appSearch.value || undefined })).data; appExpanded.value = {} }
  catch (e) { error.value = message(e) } finally { appLoading.value = false }
}
// ── Prepack trace (where it was applied) ─────────────────────────────────────
const traceOpen = ref(false), trace = ref(null), traceLoading = ref(false), traceScan = ref('')
async function openTrace(no) {
  const v = String(no || '').trim(); if (!v) return
  traceOpen.value = true; traceLoading.value = true; trace.value = null
  try { trace.value = (await dispatchApi.tracePrepack(v)).data; traceScan.value = '' }
  catch (e) { traceOpen.value = false; toast.add({ severity: 'error', summary: 'Prepack not traced', detail: message(e), life: 5000 }) }
  finally { traceLoading.value = false }
}
// ── Prepacking sessions (labour productivity) ───────────────────────────────
const session = ref(null), sessionBusy = ref(false), now = ref(Date.now())
const today = new Date().toISOString().slice(0, 10)
const prodFrom = ref(today), prodTo = ref(today), prodLoading = ref(false), productivity = ref({ workers: [], sessions: [] })
let tick = null
const elapsed = computed(() => {
  if (!session.value) return ''
  const s = Math.max(0, Math.floor((now.value - new Date(session.value.StartedAt).getTime()) / 1000))
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':')
})
const liveRate = computed(() => {
  if (!session.value) return null
  const h = (now.value - new Date(session.value.StartedAt).getTime()) / 3600000
  return h >= 1 / 60 ? Math.round((session.value.GoodPieces / h) * 10) / 10 : null
})
async function loadSession() { try { session.value = (await dispatchApi.prepackSession()).data || null } catch (e) { error.value = message(e) } }
async function startSession() {
  sessionBusy.value = true
  try { session.value = (await dispatchApi.startPrepackSession(company.value)).data } catch (e) { error.value = message(e) } finally { sessionBusy.value = false }
}
async function endSession() {
  sessionBusy.value = true
  try {
    const s = (await dispatchApi.endPrepackSession()).data
    session.value = null
    toast.add({ severity: 'success', summary: 'Prepacking session ended', detail: `${s.GoodPacks} packs · ${s.GoodPieces} pieces in ${s.Hours.toFixed(2)} h${s.PiecesPerHour != null ? ` · ${s.PiecesPerHour} pieces/h` : ''}`, life: 6000 })
    await loadProductivity()
  } catch (e) { error.value = message(e) } finally { sessionBusy.value = false }
}
// ── Productivity visuals (KPI cards + charts) ───────────────────────────────
const fmtNum = v => v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 })
const prodKpi = computed(() => {
  const s = productivity.value.sessions || []
  const sum = k => s.reduce((t, r) => t + (Number(r[k]) || 0), 0)
  const seconds = sum('Seconds'), hours = seconds / 3600
  const packs = sum('Packs'), voidPacks = sum('VoidPacks')
  const goodPacks = sum('GoodPacks'), goodPieces = sum('GoodPieces'), goodKg = sum('GoodKg')
  const rate = n => hours >= 1 / 60 ? Math.round((n / hours) * 10) / 10 : null
  return { Sessions: s.length, Workers: (productivity.value.workers || []).length, Hours: Math.round(hours * 100) / 100,
    Packs: packs, VoidPacks: voidPacks, GoodPacks: goodPacks, GoodPieces: goodPieces, GoodKg: Math.round(goodKg * 1000) / 1000,
    PiecesPerHour: rate(goodPieces), PacksPerHour: rate(goodPacks), KgPerHour: rate(goodKg),
    VoidRate: packs ? Math.round((voidPacks / packs) * 1000) / 10 : null }
})
const barMax = computed(() => Math.max(1, ...(productivity.value.workers || []).map(w => Number(w.PiecesPerHour) || 0), Number(prodKpi.value.PiecesPerHour) || 0))
const workerBars = computed(() => (productivity.value.workers || []).map(w => ({
  ...w, pct: Math.max(0, (Number(w.PiecesPerHour) || 0) / barMax.value * 100),
  tip: { title: w.UserName, rows: [['Pieces / hr', fmtNum(w.PiecesPerHour)], ['Packs / hr', fmtNum(w.PacksPerHour)], ['Kg / hr', fmtNum(w.KgPerHour)],
    ['Good pieces', fmtNum(w.GoodPieces)], ['Hours', w.Hours.toFixed(2)], ['Sessions', w.Sessions]] },
})))
const teamRateMark = computed(() => prodKpi.value.PiecesPerHour == null || (productivity.value.workers || []).length < 2 ? null : prodKpi.value.PiecesPerHour / barMax.value * 100)
const localDay = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` }
const dailyBars = computed(() => {
  const by = new Map()
  for (const s of productivity.value.sessions || []) {
    const k = localDay(s.StartedAt), e = by.get(k) || { pieces: 0, packs: 0, seconds: 0, kg: 0, sessions: 0 }
    e.pieces += Number(s.GoodPieces) || 0; e.packs += Number(s.GoodPacks) || 0; e.seconds += Number(s.Seconds) || 0; e.kg += Number(s.GoodKg) || 0; e.sessions++
    by.set(k, e)
  }
  // Every day of the chosen range (up to 62), so quiet days show as gaps.
  const days = []
  const start = new Date(`${prodFrom.value || [...by.keys()].sort()[0]}T00:00:00`), end = new Date(`${prodTo.value || [...by.keys()].sort().pop()}T00:00:00`)
  for (let d = new Date(start); d <= end && days.length < 62; d.setDate(d.getDate() + 1)) days.push(localDay(d))
  if (!days.length) days.push(...[...by.keys()].sort())
  const max = Math.max(1, ...days.map(k => by.get(k)?.pieces || 0))
  return days.map(k => {
    const e = by.get(k) || { pieces: 0, packs: 0, seconds: 0, kg: 0, sessions: 0 }, h = e.seconds / 3600
    const label = new Date(`${k}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    return { day: k, label, pieces: e.pieces, pct: e.pieces / max * 100,
      tip: { title: new Date(`${k}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
        rows: [['Good pieces', fmtNum(e.pieces)], ['Packs', fmtNum(e.packs)], ['Kg', fmtKg(e.kg)], ['Hours', h.toFixed(2)],
          ['Pieces / hr', h >= 1 / 60 ? fmtNum(Math.round(e.pieces / h * 10) / 10) : '—'], ['Sessions', e.sessions]] } }
  })
})
const dailyMax = computed(() => Math.max(0, ...dailyBars.value.map(d => d.pieces)))
const tip = ref(null)
function showTip(e, t) {
  const r = e.currentTarget.getBoundingClientRect()
  const x = e.clientX || (r.left + r.width / 2), y = e.clientY || r.top
  tip.value = { ...t, x: Math.min(x + 14, window.innerWidth - 220), y: Math.max(8, y - 12) }
}
async function loadProductivity() {
  prodLoading.value = true
  try { productivity.value = (await dispatchApi.prepackProductivity({ from: prodFrom.value, to: prodTo.value })).data } catch (e) { error.value = message(e) } finally { prodLoading.value = false }
}
onMounted(() => { loadAll(); loadSession(); loadProductivity(); tick = setInterval(() => { now.value = Date.now() }, 1000) })
onBeforeUnmount(() => clearInterval(tick))
</script>
<style scoped>
.prepacks-page{display:flex;flex-direction:column;gap:1rem}
.prepacks-page{color:var(--bc-text)}
.prepacks-page>header p,.card small{color:var(--bc-text-muted)}
.card{background:var(--bc-surface-card);color:var(--bc-text);border:1px solid var(--bc-border);border-radius:8px;padding:1rem}
.card :deep(.p-datatable){background:var(--bc-surface-card)}
.card :deep(.p-datatable-thead > tr > th),.card :deep(.p-datatable-tbody > tr > td),.card :deep(.p-paginator){background:var(--bc-surface-card);color:var(--bc-text);border-color:var(--bc-border)}
.card :deep(.p-datatable-thead > tr > th){background:var(--bc-surface-raised)}
.card :deep(.p-datatable-striped .p-datatable-tbody > tr.p-row-odd > td){background:var(--bc-surface)}
/* Hover: the global rule forces dark-blue text, so give hovered rows a light band here too. */
.card :deep(.p-datatable-tbody > tr:hover > td){background:#e8eef7 !important;color:#102a56 !important}
.card :deep(.p-datatable-tbody > tr:hover > td small),.card :deep(.p-datatable-tbody > tr:hover .link){color:#102a56 !important}
.acc{padding:0}
.acc>summary{display:flex;align-items:center;gap:.6rem;padding:.85rem 1rem;cursor:pointer;list-style:none;border-radius:8px;user-select:none}
.acc>summary::-webkit-details-marker{display:none}
.acc>summary:hover{background:var(--bc-surface-raised)}
.acc>summary:focus-visible{outline:2px solid var(--p-primary-color);outline-offset:-2px}
.acc>summary h3{margin:0;font-size:1.05rem}
.acc-icon{transition:transform .15s;color:var(--bc-text-muted)}
.acc[open]>.acc-icon,.acc[open]>summary .acc-icon{transform:rotate(90deg)}
.acc-meta{margin-left:auto;color:var(--bc-text-muted)}
.acc>:not(summary){margin-left:1rem;margin-right:1rem}
.acc>:last-child{margin-bottom:1rem}
@media (prefers-reduced-motion:reduce){.acc-icon{transition:none}}
/* Productivity KPI cards + charts (dark app surface; bar hue validated vs #222838) */
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(10rem,1fr));gap:.6rem;margin:.75rem 0}
.kpi{display:grid;gap:.2rem;align-content:start;padding:.8rem 1rem;background:var(--bc-surface-raised);border:1px solid var(--bc-border);border-radius:10px}
.kpi small{color:var(--bc-text-muted)}
.kpi strong{font-size:1.6rem;font-weight:600;color:var(--bc-text);line-height:1.1}
.kpi span{font-size:.8rem;color:var(--bc-text-muted)}
.kpi-hero{grid-column:span 2;border-color:#338ced}
.kpi-hero strong{font-size:3rem}
.kpi-warn{border-color:#d28e05}.kpi-warn span{color:#f2c14e}
@media (max-width:640px){.kpi-hero{grid-column:span 1}.kpi-hero strong{font-size:2.4rem}}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(20rem,1fr));gap:.75rem;margin-bottom:.75rem}
.chart{margin:0;padding:.85rem 1rem;background:var(--bc-surface-raised);border:1px solid var(--bc-border);border-radius:10px;min-width:0}
.chart figcaption{font-weight:600;margin-bottom:.6rem;color:var(--bc-text)}
.chart-note{display:flex;align-items:center;gap:.4rem;margin-top:.5rem;color:var(--bc-text-muted)}
.hbars{display:grid;gap:.15rem}
.hbar-row{display:grid;grid-template-columns:minmax(6rem,9rem) 1fr 3.5rem;align-items:center;gap:.6rem;padding:.3rem .25rem;border-radius:6px;outline:none}
.hbar-row:hover,.hbar-row:focus-visible{background:rgba(255,255,255,.05)}
.hbar-row:focus-visible{box-shadow:0 0 0 2px #338ced}
.hbar-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--bc-text);font-size:.85rem}
.hbar-track{position:relative;height:14px}
.hbar{position:absolute;left:0;top:0;bottom:0;background:#338ced;border-radius:0 4px 4px 0;min-width:2px}
.avg-mark{position:absolute;top:-4px;bottom:-4px;width:0;border-left:2px dashed var(--bc-text-muted)}
.avg-key{display:inline-block;width:0;height:12px;border-left:2px dashed var(--bc-text-muted)}
.hbar-val{text-align:right;color:var(--bc-text);font-size:.85rem;font-variant-numeric:tabular-nums}
.cols-wrap{display:grid;grid-template-columns:auto 1fr;gap:.4rem;height:160px}
.cols-axis{display:flex;flex-direction:column;justify-content:space-between;font-size:.7rem;color:var(--bc-text-muted);text-align:right;font-variant-numeric:tabular-nums}
.cols{display:flex;align-items:flex-end;gap:2px;border-bottom:1px solid var(--bc-border);background:linear-gradient(to bottom,transparent calc(50% - .5px),rgba(255,255,255,.06) calc(50% - .5px),rgba(255,255,255,.06) calc(50% + .5px),transparent calc(50% + .5px))}
.col-slot{flex:1;height:100%;display:flex;align-items:flex-end;min-width:3px;cursor:default;outline:none;border-radius:4px 4px 0 0}
.col-slot:hover,.col-slot:focus-visible{background:rgba(255,255,255,.05)}
.col-slot:focus-visible{box-shadow:0 0 0 2px #338ced}
.col{display:block;width:100%;max-width:28px;margin:0 auto;background:#338ced;border-radius:4px 4px 0 0}
.cols-x{display:flex;justify-content:space-between;padding-left:2.2rem;margin-top:.25rem;font-size:.7rem;color:var(--bc-text-muted)}
.viz-tip{position:fixed;z-index:1200;transform:translateY(-100%);min-width:11rem;padding:.5rem .65rem;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,.35);pointer-events:none;font-size:.8rem}
.viz-tip strong{display:block;margin-bottom:.3rem}
.viz-tip div{display:flex;justify-content:space-between;gap:1rem}.viz-tip div span{color:#cbd5e1}.viz-tip b{font-weight:600;font-variant-numeric:tabular-nums}
.totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(8rem,1fr));gap:.5rem;margin:.5rem 0}
.totals>div{display:grid;gap:.15rem;padding:.6rem .75rem;background:var(--bc-surface-raised);border:1px solid var(--bc-border);border-radius:8px}
.totals strong{font-size:1.25rem;font-variant-numeric:tabular-nums;color:var(--bc-text)}
.view-toggle{display:flex;gap:.4rem;margin:.5rem 0}
.view-toggle button{padding:.5rem .9rem;border:1px solid var(--bc-border);border-radius:6px;background:var(--bc-surface-card);color:var(--bc-text);cursor:pointer}
.view-toggle button[aria-pressed="true"]{background:var(--bc-surface-raised);border-color:var(--p-primary-color);box-shadow:inset 0 -2px var(--p-primary-color)}
.sub-table{width:100%;border-collapse:collapse;font-size:.85rem;background:var(--bc-surface);color:var(--bc-text)}
.sub-table th,.sub-table td{padding:.35rem .5rem;text-align:left;border-bottom:1px solid var(--bc-border);color:var(--bc-text);vertical-align:top}
.sub-table th{background:var(--bc-surface-raised)}
.chip-link{margin-right:.5rem}
.stock-actions{justify-content:flex-end;margin-bottom:.5rem}
.pp-nos{display:flex;flex-wrap:wrap;gap:.15rem .1rem;max-width:22rem}
.link{border:0;background:transparent;padding:0;color:#60a5fa;font:inherit;font-weight:600;text-decoration:underline;cursor:pointer}
/* Trace dialog (PrimeVue dialogs render light): dark panels like the rest of the app. */
.trace-head,.trace-line{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.5rem}
.trace-head>div,.trace-line>div{display:grid;gap:.2rem;padding:.6rem .75rem;background:#1e293b;color:#f8fafc;border:1px solid #334155;border-radius:8px}
.trace-head small,.trace-line small{color:#cbd5e1}
/* main.css colours every .p-dialog strong/div/span near-black; restate light text on the dark panels. */
.trace-head strong,.trace-line strong,.trace-table td,.trace-table th,.trace-table strong,.trace-table span{color:#f8fafc}
.trace-table{width:100%;border-collapse:collapse;font-size:.85rem;background:#1e293b;color:#f8fafc;border-radius:6px;overflow:hidden}
.trace-table th,.trace-table td{padding:.4rem .6rem;text-align:left;border-bottom:1px solid #334155;vertical-align:top}
.trace-table th{background:#0f172a}.trace-table small{color:#cbd5e1}
.trace-table tr.current td{background:#134e4a}
.st-available,.ev-made{color:#16a34a}.st-used,.ev-applied{color:#2563eb}.st-void,.ev-voided{color:#dc2626}.ev-removed{color:#d97706}
.trace-table .ev-made{color:#4ade80}.trace-table .ev-applied{color:#60a5fa}.trace-table .ev-voided{color:#f87171}.trace-table .ev-removed{color:#fbbf24}
.trace-head .st-available{color:#4ade80}.trace-head .st-used{color:#60a5fa}.trace-head .st-void{color:#f87171}
.form-row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:flex-end}
.form-row label{display:flex;flex-direction:column;gap:.25rem;min-width:9rem}
.grow{flex:1;min-width:14rem}
.session-bar{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between}
.timer{font-size:1.7rem;font-variant-numeric:tabular-nums;font-weight:700}
.rate{display:grid;gap:.15rem;text-align:right}.rate strong{font-size:1.3rem;font-variant-numeric:tabular-nums}
h4{margin:.75rem 0 .35rem}
h3{margin:0 0 .5rem}
.field{display:flex;flex-direction:column;gap:.25rem;margin:.75rem 0 .5rem}
.chips{display:flex;flex-wrap:wrap;gap:.35rem}
.hint{margin:0;color:var(--p-text-muted-color,#666);font-size:.9rem}
</style>
