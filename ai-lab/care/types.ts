// Shapes returned by /api/ai-lab/care/*.  Kept in step with server/care/*.mjs.

export type Role = 'user' | 'partner' | 'admin';
export interface CareUser { id: string; name: string; email: string; role: Role }
export interface Features { accounts: boolean; provider: string; documents: boolean; freshStockHours: number; sosMaxOpen: number }
export interface LatLng { lat: number; lng: number; label?: string }

export type Color = 'green' | 'yellow' | 'red' | 'grey';

export interface Medicine {
  id: string; name: string; genericName: string; category: string; description?: string;
  catalogPrice: number | null; requiresPrescription: boolean; isCritical?: boolean;
}

export interface PharmacyPublic {
  id: string; name: string; address: string; phone: string; type: string; rating: number;
  location: { lat: number; lng: number } | null; locationNote: string | null; hours: string | null;
  delivery: { offered: boolean; radiusKm: number } | null;
  verification: { status: string; verifiedAt: string | null; licenseNumber?: string };
  isVerified: boolean; distanceKm: number | null;
}

export interface RadarRow {
  pharmacy: PharmacyPublic; color: Color; label: string; reason: string; source: string; status: string | null;
  lastVerifiedAt: string | null; quantity: number | null; price: number | null;
  batchNumber: string | null; expiryDate: string | null; manufacturer: string | null;
}
export interface RadarResult {
  medicine: Medicine & { catalogPrice: number | null }; freshStockHours: number; counts: Record<Color, number>;
  results: RadarRow[]; hiddenWithoutLocation: number; asOf: string;
}

export interface SosResponse {
  id: string; sosId: string; pharmacyId: string; pharmacyName: string; availability: 'available' | 'partial' | 'unavailable';
  price: number | null; quantityAvailable: number; fulfilment: 'collection' | 'delivery' | 'both' | null; etaMinutes: number | null; note: string | null;
  createdAt: string; updatedAt: string; distanceKm: number | null;
  pharmacy: { id: string; name: string; address: string; phone: string; location: { lat: number; lng: number } | null; verified: boolean } | null;
}
export interface Sos {
  id: string; medicineId: string | null; medicineName: string; dosage: string | null; quantity: number; notes: string | null; needsPrescription: boolean;
  location: LatLng; radiusKm: number; status: 'open' | 'fulfilled' | 'cancelled' | 'expired'; createdAt: string; expiresAt: string; closedAt?: string;
  notifiedCount: number; responses: SosResponse[]; fulfilledBy?: string | null;
}
export interface SosInboxItem {
  id: string; medicineName: string; medicineId: string | null; dosage: string | null; quantity: number; notes: string | null; needsPrescription: boolean;
  requesterName: string; areaLabel: string | null; distanceKm: number | null; status: Sos['status']; createdAt: string; expiresAt: string;
  myResponse: Omit<SosResponse, 'pharmacy' | 'distanceKm' | 'id'> | null;
}

export interface MissionItemDraft { medicineId: string | null; name: string; dosage: string; quantity: number; requiresPrescription: boolean; prescriptionId: string | null; genericName?: string }
export interface MissionDraft { title: string; location: LatLng | null; radiusKm: number; items: MissionItemDraft[] }
export interface PlanStopItem { key: string; name: string; quantity: number; color: Color; label: string; lastVerifiedAt: string | null; unitPrice: number | null; priceSource: string }
export interface PlanStop {
  order: number; pharmacy: { id: string; name: string; address: string; phone: string; location: { lat: number; lng: number }; verified: boolean };
  distanceFromYouKm: number; items: PlanStopItem[]; subtotal: number;
}
export interface Plan {
  id: string; name: string; description: string; alsoBest: string[]; stops: PlanStop[];
  totals: { medicinesCovered: number; confirmedCount: number; needsConfirmationCount: number; visits: number; straightLineRoundTripKm: number; estimatedCost: number; itemsWithoutPrice: number };
}
export interface MissionPlan {
  items: { key: string; name: string; requiresPrescription: boolean; prescription: string; inCatalogue: boolean; notes: string[] }[];
  plans: Plan[]; unavailable: { key: string; name: string; reason: string }[];
  comparison: { pharmacy: { id: string; name: string; verified: boolean; phone: string }; distanceKm: number; covers: number; of: number; confirmed: number; total: number; missing: string[] }[];
  prescriptionsNeeded: { name: string; status: string }[];
  summary: { medicines: number; coverable: number; unavailable: number; pharmaciesConsidered: number; searchRadiusKm: number };
  notes: string[]; computedAt: string;
}
export interface SavedMission { id: string; title: string; location: LatLng; radiusKm: number; items: { medicineId: string | null; name: string | null; dosage: string | null; quantity: number; requiresPrescription: boolean; prescriptionId: string | null }[]; status: string; updatedAt: string }

export interface Member { id: string; name: string; relationship: string; dateOfBirth: string | null; notes: string | null; access: 'owner' | 'manage' | 'view'; ownerName?: string; activeMedicines?: number; refillsDue?: number }
export interface Refill { state: 'ok' | 'refill_soon' | 'overdue' | 'as_needed' | 'stopped'; daysLeft?: number; runOutDate?: string; remainingUnits?: number; refillByDate?: string }
export interface MemberMedicine {
  id: string; name: string; medicineId: string | null; dosage: string | null; instructions: string | null; unitsPerDose: number; dosesPerDay: number;
  supplyUnits: number; supplyAsOf: string; refillQuantity: number | null; refillLeadDays: number; recurring: boolean; status: 'active' | 'stopped'; refill: Refill;
}
export interface Prescription { id: string; memberId: string; memberName?: string; title: string; doctorName: string | null; issuedOn: string | null; validUntil: string | null; mime: string; size: number; uploadedAt: string; fileName: string }
export interface HistoryEvent { id: string; medName: string; kind: string; at: string; byName: string; details: Record<string, unknown> }

export interface ShortageRow {
  id: string; name: string; genericName?: string; category?: string; sufficient: boolean; needMore: string[]; events: number; observedPharmacies: number; spanDays: number;
  availabilityRate: number | null; recentRate: number | null; trend: 'declining' | 'improving' | 'stable' | 'unknown'; trendDeltaPoints: number | null;
  alert: 'shortage' | 'watch' | null; currentlyUnavailable: number; currentlyAvailable: number;
  demand: DemandStats;
}
export interface DemandStats { sufficient: boolean; last7Days: number; previous7Days: number; changePercent: number | null; breakdownLast7Days: { searches: number; sos: number; missions: number } }
export interface ShortageOverview {
  generatedAt: string; windowDays: number; disclaimer: string;
  data: { stockReports: number; medicinesTracked: number; pharmaciesReporting: number; historySpanDays: number; thresholds: { minReports: number; minPharmacies: number; minDays: number } };
  alerts: ShortageRow[]; frequentlyUnavailable: ShortageRow[]; medicines: ShortageRow[]; demandTrends: (DemandStats & { id: string; name: string })[];
}
export interface ShortageDetail extends Omit<ShortageRow, 'id' | 'name'> {
  medicine: { id: string; name: string; genericName: string; category: string }; windowDays: number;
  series: { date: string; availabilityRate: number | null }[];
  restock: { available: boolean; message: string; basedOnOutages: number; needed?: number; typicalOutageHours?: { p25: number; median: number; p75: number }; window?: { from: string; to: string }; longerThanUsual?: boolean };
  currentOutages: { pharmacy: string; since: string }[]; generatedAt: string; disclaimer: string;
}

export interface PassportListing {
  pharmacy: { id: string; name: string; address: string; phone: string; verified: boolean; verifiedAt: string | null };
  stock: { color: Color; label: string; reason: string; status: string | null; quantity: number | null; lastVerifiedAt: string | null; source: string };
  pharmacyProvided: { manufacturer: string | null; batchNumber: string | null; expiryDate: string | null; price: number | null };
  independentChecks: { source: string; reference: string; result: string; note: string | null; checkedOn: string; batchNumber: string | null }[];
  checklist: { key: string; label: string; state: 'yes' | 'no'; source: string | null; detail: string }[];
  notices: { level: string; title: string; body: string }[];
}
export interface Passport {
  medicine: Medicine & { description: string; source: string }; listings: PassportListing[];
  notices: { level: string; title: string; body: string; origin: string; source?: { name: string; url: string | null; publishedOn: string } }[];
  guidance: string[]; legend: Record<string, string>; statement: string; generatedAt: string;
}

export interface PharmacyProfile {
  id: string; name: string; address: string; phone: string; verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected' | 'suspended'; verifiedAt: string | null;
  reviewNote: string | null; licenseNumber: string; locationConfirmed: boolean; location: LatLng | null; mapLocation: { lat: number; lng: number } | null; locationNote: string | null;
  hours: string; delivery: { offered: boolean; radiusKm: number }; canSubmit: boolean;
  documents: { id: string; name: string; kind: string; mime: string; size: number; uploadedAt: string }[];
}
export interface StockRecord {
  medicineId: string; medicineName: string; genericName: string; status: 'available' | 'low' | 'unavailable'; quantity: number | null; price: number | null;
  batchNumber: string | null; expiryDate: string | null; manufacturer: string | null; lastVerifiedAt: string; classification: { color: Color; label: string };
}
export interface PharmacyAnalytics {
  totals: { tracked: number; available: number; unavailable: number; lowStock: number; needingReverification: number }; reportsLast30Days: number; hasHistory: boolean;
  daily: { date: string; inStock: number; unavailable: number; tracked: number }[];
  perMedicine: { id: string; name: string; reports: number; availabilityRate: number | null; outages: number; currentlyOut: boolean }[];
}
export interface AdminPharmacy extends Omit<PharmacyProfile, 'mapLocation' | 'locationNote'> { submittedAt: string | null }
export interface Notification { id: string; type: string; title: string; body: string; link: string | null; createdAt: string; readAt: string | null }
export interface AuditEntry { id: string; at: string; actorId: string; actorRole: string; action: string; targetType: string; targetId: string; meta: Record<string, unknown> }
export interface Grants {
  given: { id: string; caregiverName: string; caregiverEmail: string; memberIds: string[]; permission: 'view' | 'manage'; createdAt: string }[];
  received: { id: string; ownerName: string; memberIds: string[]; permission: 'view' | 'manage' }[]; pendingInvites: number;
}
export interface OverviewPerson { memberId: string; name: string; relationship: string; medicines: { id: string; name: string; checked: boolean; refill: Refill; best: { color: Color; label: string; pharmacy: string; distanceKm: number | null; lastVerifiedAt: string | null } | null }[] }
