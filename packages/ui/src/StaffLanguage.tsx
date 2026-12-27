import { useEffect, useState } from 'react';
import { billingCopy } from './staffCopyBilling';

export type StaffLanguage = 'en' | 'gu' | 'hi';
const KEY = 'jamanvaar_staff_language';
const EVENT = 'jamanvaar-staff-language';
const copy: Record<string, [string, string]> = {
  ...billingCopy,
  'Shift & Cash Management':['પાળી અને રોકડ વ્યવસ્થાપન','शिफ्ट और नकद प्रबंधन'],
  'Manage cashier shifts, cash drawer movements, float reconciliation and settlements.':['કેશિયરની પાળી, રોકડની આવક-જાવક અને હિસાબ મેળવો.','कैशियर शिफ्ट, नकद आवक-जावक और हिसाब का मिलान करें।'],
  '+ Cash Movement':['+ રોકડ આવક-જાવક','+ नकद आवक-जावक'], 'Close Shift':['પાળી બંધ કરો','शिफ्ट बंद करें'], '+ Open New Shift':['+ નવી પાળી શરૂ કરો','+ नई शिफ्ट शुरू करें'],
  'Active Shift #':['ચાલુ પાળી #','चालू शिफ्ट #'], '● SHIFT OPEN':['● પાળી ચાલુ','● शिफ्ट खुली'], 'Cashier:':['કેશિયર:','कैशियर:'], 'Terminal:':['ટર્મિનલ:','टर्मिनल:'], 'Opened:':['શરૂઆત:','शुरुआत:'],
  'Expected Drawer Cash':['અપેક્ષિત ગલ્લાની રોકડ','अपेक्षित दराज नकद'], 'Total Shift Sales':['પાળીનું કુલ વેચાણ','शिफ्ट की कुल बिक्री'], 'Completed Orders':['પૂર્ણ ઓર્ડર','पूरे ऑर्डर'],
  'Cash Sales Added':['વેચાણની ઉમેરેલી રોકડ','बिक्री का जोड़ा नकद'], 'Counter cash receipts':['કાઉન્ટરની રોકડ રસીદો','काउंटर की नकद रसीदें'], 'UPI / Digital QR':['UPI / ડિજિટલ QR','UPI / डिजिटल QR'],
  'Direct bank settlement':['સીધી બેંક ચુકવણી','सीधा बैंक भुगतान'], 'Opening Cash Float':['શરૂઆતની રોકડ','शुरुआती नकद'], 'Starting drawer balance':['ગલ્લાનું શરૂઆતનું બેલેન્સ','दराज का शुरुआती शेष'],
  'Cash Drawer Mathematical Reconciliation':['ગલ્લાની રોકડનો હિસાબ','दराज नकद का हिसाब'], 'REAL-TIME MATH':['ચાલુ હિસાબ','वर्तमान हिसाब'], 'Opening Float:':['શરૂઆતની રોકડ:','शुरुआती नकद:'],
  '+ Cash Sales:':['+ રોકડ વેચાણ:','+ नकद बिक्री:'], '+ Cash In (Paid In):':['+ ઉમેરેલી રોકડ:','+ जमा नकद:'], '- Cash Out (Paid Out):':['- કાઢેલી રોકડ:','- निकाला नकद:'],
  '= Current Expected Cash in Drawer:':['= ગલ્લાની અપેક્ષિત રોકડ:','= दराज में अपेक्षित नकद:'], 'Shift Payment Channel Breakdown':['પાળીની ચુકવણી પદ્ધતિઓ','शिफ्ट की भुगतान विधियाँ'],
  'TENDER SETTLEMENT':['ચુકવણીનો હિસાબ','भुगतान का हिसाब'], 'Cash Collections:':['મળેલી રોકડ:','प्राप्त नकद:'], 'UPI / Bharat QR:':['UPI / ભારત QR:','UPI / भारत QR:'],
  'Card POS Terminal:':['કાર્ડ ટર્મિનલ:','कार्ड टर्मिनल:'], 'Discounts Granted:':['આપેલું ડિસ્કાઉન્ટ:','दी गई छूट:'], 'Total Billed (incl. GST):':['કુલ બિલ (GST સહિત):','कुल बिल (GST सहित):'],
  'Cash Movements in this Shift (':['આ પાળીની રોકડ આવક-જાવક (','इस शिफ्ट की नकद आवक-जावक ('], '+ Record Movement':['+ આવક-જાવક નોંધો','+ आवक-जावक दर्ज करें'], By:['દ્વારા','द्वारा'],
  'No cash in/out float adjustments recorded during this shift.':['આ પાળીમાં રોકડની આવક-જાવક નોંધાઈ નથી.','इस शिफ्ट में नकद आवक-जावक दर्ज नहीं हुई।'],
  'No Active Cashier Shift':['કેશિયરની પાળી ચાલુ નથી','कैशियर की शिफ्ट चालू नहीं'],
  'Open a new shift with a starting drawer float to begin accepting counter billing and tracking cash reconciliation.':['કાઉન્ટર બિલિંગ અને રોકડનો હિસાબ શરૂ કરવા શરૂઆતની રોકડ સાથે નવી પાળી શરૂ કરો.','काउंटर बिलिंग और नकद हिसाब शुरू करने के लिए शुरुआती नकद के साथ नई शिफ्ट खोलें।'],
  'Open Cashier Shift Now':['કેશિયરની પાળી શરૂ કરો','कैशियर शिफ्ट शुरू करें'], 'Historical Shift Archives':['અગાઉની પાળીઓ','पिछली शिफ्टें'],
  'Permanent cashier shift records, actual counts, and variance audits.':['પાળીના કાયમી રેકોર્ડ, વાસ્તવિક ગણતરી અને તફાવતના હિસાબ.','शिफ्ट के स्थायी रिकॉर्ड, वास्तविक गिनती और अंतर के हिसाब।'],
  'Total Sales:':['કુલ વેચાણ:','कुल बिक्री:'], 'Orders Handled:':['સંભાળેલા ઓર્ડર:','संभाले ऑर्डर:'], 'Cash Collected:':['મળેલી રોકડ:','प्राप्त नकद:'], 'Counted Cash:':['ગણેલી રોકડ:','गिना नकद:'],
  'View Details':['વિગતો જુઓ','विवरण देखें'], 'Start New Cashier Shift':['નવી કેશિયર પાળી શરૂ કરો','नई कैशियर शिफ्ट शुरू करें'], 'POS Terminal:':['POS ટર્મિનલ:','POS टर्मिनल:'],
  'Assigned Cashier:':['સોંપાયેલ કેશિયર:','नियुक्त कैशियर:'], 'Opening Date & Time:':['શરૂઆતની તારીખ અને સમય:','शुरुआत की तारीख और समय:'],
  'Opening Cash Float in Drawer (₹):':['ગલ્લાની શરૂઆતની રોકડ (₹):','दराज का शुरुआती नकद (₹):'], 'Opening Note (Optional):':['શરૂઆતની નોંધ (વૈકલ્પિક):','शुरुआती टिप्पणी (वैकल्पिक):'],
  Cancel:['રદ કરો','रद्द करें'], 'Start Shift':['પાળી શરૂ કરો','शिफ्ट शुरू करें'], 'Record Cash Movement':['રોકડની આવક-જાવક નોંધો','नकद आवक-जावक दर्ज करें'], 'Shift #':['પાળી #','शिफ्ट #'], Drawer:['ગલ્લો','दराज'],
  '↓ Cash In (Paid In)':['↓ રોકડ ઉમેરો','↓ नकद जमा करें'], '↑ Cash Out (Paid Out)':['↑ રોકડ કાઢો','↑ नकद निकालें'], 'Amount (₹):':['રકમ (₹):','राशि (₹):'], 'Reason / Purpose:':['કારણ / હેતુ:','कारण / उद्देश्य:'],
  'Petty Cash Expense (Daily Dairy, Ice, Vegetables)':['નાના ખર્ચ (દૂધ, બરફ, શાકભાજી)','छोटे खर्च (दूध, बर्फ, सब्जियाँ)'], 'Bank Float Top-up (Added Change)':['બેંકમાંથી રોકડ ઉમેરો (છૂટા પૈસા)','बैंक से नकद जोड़ें (छुट्टे पैसे)'],
  'Safe Drop (Excess Cash Removal to Safe)':['વધારાની રોકડ તિજોરીમાં મૂકો','अतिरिक्त नकद तिजोरी में रखें'], 'Owner Withdrawal / Handover':['માલિકને રોકડ આપો / સોંપણી','मालिक को नकद दें / हस्तांतरण'],
  'Cashier Change Correction':['કેશિયરની રોકડ સુધારણા','कैशियर नकद सुधार'], 'Optional Details:':['વૈકલ્પિક વિગતો:','वैकल्पिक विवरण:'], 'Confirm Movement':['આવક-જાવકની પુષ્ટિ કરો','आवक-जावक की पुष्टि करें'],
  'Close Cashier Shift & Settle Drawer':['કેશિયરની પાળી બંધ કરો અને ગલ્લાનો હિસાબ મેળવો','कैशियर शिफ्ट बंद करें और दराज का हिसाब मिलाएँ'], 'Cash Sales Collected:':['રોકડ વેચાણની વસૂલાત:','नकद बिक्री की वसूली:'],
  'Net Cash Movements:':['ચોખ્ખી રોકડ આવક-જાવક:','शुद्ध नकद आवक-जावक:'], 'Expected Drawer Cash:':['ગલ્લાની અપેક્ષિત રોકડ:','दराज का अपेक्षित नकद:'],
  'Cash Drawer Denomination Count':['ગલ્લાની નોટો ગણો','दराज के नोट गिनें'], 'CURRENCY CALCULATOR':['નોટોની ગણતરી','नोटों की गणना'], 'Coins (₹)':['સિક્કા (₹)','सिक्के (₹)'],
  'Calculated Variance:':['ગણેલો તફાવત:','गणना का अंतर:'], 'I have counted the cash in this register. Zero means the drawer is empty.':['મેં આ ગલ્લાની રોકડ ગણી છે. શૂન્ય એટલે ગલ્લો ખાલી છે.','मैंने इस दराज का नकद गिना है। शून्य का अर्थ है दराज खाली है।'],
  'Explanation for Cash Discrepancy (Required):':['રોકડના તફાવતનું કારણ (જરૂરી):','नकद अंतर का कारण (आवश्यक):'], 'Finalize & Close Shift':['હિસાબ પૂર્ણ કરીને પાળી બંધ કરો','हिसाब पूरा करके शिफ्ट बंद करें'],
  'Shift Statement —':['પાળીનો હિસાબ —','शिफ्ट का हिसाब —'], Print:['છાપો','प्रिंट करें'], PDF:['PDF અહેવાલ','PDF रिपोर्ट'], 'Total Sales':['કુલ વેચાણ','कुल बिक्री'],
  'Cash Sales':['રોકડ વેચાણ','नकद बिक्री'], 'Counted Cash':['ગણેલી રોકડ','गिना नकद'], 'Shift Timing & Reconciliation':['પાળીનો સમય અને હિસાબ','शिफ्ट का समय और मिलान'],
  'Opened At:':['શરૂઆત:','शुरुआत:'], 'Closed At:':['બંધ સમય:','बंद समय:'], 'Expected Drawer:':['અપેક્ષિત ગલ્લો:','अपेक्षित दराज:'], 'Closing Variance:':['બંધ કરતી વખતનો તફાવત:','बंद करते समय का अंतर:'], 'Notes:':['નોંધો:','टिप्पणियाँ:'],
  Pending:['બાકી','लंबित'], 'Diner requests for water, extra cutlery, table cleaning, and staff assistance.':['પાણી, વાસણ, ટેબલ સફાઈ અને મદદ માટે ગ્રાહકની વિનંતીઓ.','पानी, बर्तन, मेज़ सफाई और सहायता के लिए ग्राहक अनुरोध।'],
  '+ Log Guest Request':['+ ગ્રાહકની વિનંતી નોંધો','+ ग्राहक अनुरोध दर्ज करें'], TABLE:['ટેબલ','मेज़'], 'm ago':['મિનિટ પહેલાં','मिनट पहले'], 'Guest Note:':['ગ્રાહકની નોંધ:','ग्राहक टिप्पणी:'],
  Accept:['સ્વીકારો','स्वीकारें'], 'Mark Done':['પૂર્ણ ચિહ્નિત કરો','पूरा चिह्नित करें'], 'All Guest Requests Completed!':['બધી ગ્રાહક વિનંતીઓ પૂર્ણ!','सभी ग्राहक अनुरोध पूरे!'],
  'No pending diner requests on your floor right now.':['હાલ તમારા વિભાગમાં કોઈ ગ્રાહક વિનંતી બાકી નથી.','अभी आपके क्षेत्र में कोई ग्राहक अनुरोध लंबित नहीं है।'], 'Log Guest Request':['ગ્રાહકની વિનંતી નોંધો','ग्राहक अनुरोध दर्ज करें'],
  'Table Number':['ટેબલ નંબર','मेज़ नंबर'], 'Request Type':['વિનંતીનો પ્રકાર','अनुरोध प्रकार'], 'Special Note':['ખાસ નોંધ','विशेष टिप्पणी'], 'Submit Request':['વિનંતી મોકલો','अनुरोध भेजें'],
  'CANCELLED: stop cooking this ticket':['રદ: આ ઓર્ડર બનાવવાનું બંધ કરો','रद्द: यह ऑर्डर बनाना बंद करें'], 'A dish on this ticket was cancelled: do not cook it.':['આ ઓર્ડરની એક વાનગી રદ થઈ છે: તેને બનાવશો નહીં.','इस ऑर्डर का एक व्यंजन रद्द हुआ है: उसे न बनाएँ।'],
  'Normal priority':['સામાન્ય પ્રાથમિકતા','सामान्य प्राथमिकता'], 'Urgent · cook first':['તાત્કાલિક · પહેલાં બનાવો','तत्काल · पहले बनाएँ'], 'of the order ready':['ઓર્ડરમાંથી તૈયાર','ऑर्डर में तैयार'],
  'Scheduled pickup:':['નક્કી કરેલ પિકઅપ:','निर्धारित पिकअप:'], 'Start preparation by':['આ સમય સુધી બનાવવાનું શરૂ કરો','इस समय तक बनाना शुरू करें'], CANCELLED:['રદ','रद्द'],
  'Allergy or diet request on this ticket':['આ ઓર્ડરમાં એલર્જી અથવા આહારની વિનંતી','इस ऑर्डर में एलर्जी या आहार अनुरोध'], 'Got it: dismiss':['સમજાયું: બંધ કરો','समझ गया: बंद करें'], 'Waiting for captain':['કેપ્ટનની રાહ જુઓ','कैप्टन की प्रतीक्षा करें'], Recall:['પાછું બોલાવો','वापस बुलाएँ'],
  'more guest':['વધુ ગ્રાહક','और ग्राहक'], waiting:['રાહ જુએ છે','प्रतीक्षा में'], 'Acknowledge — On My Way':['સ્વીકારો — હું આવી રહ્યો છું','स्वीकारें — मैं आ रहा हूँ'],
  'Staff practice': ['સ્ટાફની પ્રેક્ટિસ', 'कर्मचारी अभ्यास'],
  'Practice only: no real order, payment, stock change or printing.': ['ફક્ત પ્રેક્ટિસ: વાસ્તવિક ઓર્ડર, ચુકવણી, સ્ટોક ફેરફાર કે પ્રિન્ટ નહીં.', 'केवल अभ्यास: वास्तविक ऑर्डर, भुगतान, स्टॉक बदलाव या प्रिंट नहीं।'],
  'Practice progress': ['પ્રેક્ટિસની પ્રગતિ', 'अभ्यास की प्रगति'],
  'Choose a practice dish': ['પ્રેક્ટિસ માટે વાનગી પસંદ કરો', 'अभ्यास के लिए व्यंजन चुनें'],
  'Review the practice order': ['પ્રેક્ટિસ ઓર્ડર તપાસો', 'अभ्यास ऑर्डर जाँचें'],
  'Prepare the practice order': ['પ્રેક્ટિસ ઓર્ડર તૈયાર કરો', 'अभ्यास ऑर्डर तैयार करें'],
  'Serve the practice order': ['પ્રેક્ટિસ ઓર્ડર પીરસો', 'अभ्यास ऑर्डर परोसें'],
  'Collect the practice payment': ['પ્રેક્ટિસ ચુકવણી લો', 'अभ्यास भुगतान लें'],
  'Practice completed': ['પ્રેક્ટિસ પૂર્ણ થઈ', 'अभ्यास पूरा हुआ'],
  'Add practice dish': ['પ્રેક્ટિસ વાનગી ઉમેરો', 'अभ्यास व्यंजन जोड़ें'],
  'Send practice KOT': ['પ્રેક્ટિસ KOT મોકલો', 'अभ्यास KOT भेजें'],
  'Mark practice ready': ['પ્રેક્ટિસ તૈયાર ચિહ્નિત કરો', 'अभ्यास तैयार चिह्नित करें'],
  'Mark practice served': ['પ્રેક્ટિસ પીરસેલ ચિહ્નિત કરો', 'अभ्यास परोसा चिह्नित करें'],
  'Confirm practice collection': ['પ્રેક્ટિસ ચુકવણીની પુષ્ટિ કરો', 'अभ्यास भुगतान की पुष्टि करें'],
  'Practice dish': ['પ્રેક્ટિસ વાનગી', 'अभ्यास व्यंजन'],
  'Review order': ['ઓર્ડર તપાસો', 'ऑर्डर जाँचें'],
  'Payment method': ['ચુકવણી પદ્ધતિ', 'भुगतान विधि'],
  'Start again': ['ફરી શરૂ કરો', 'फिर शुरू करें'], Done: ['પૂર્ણ', 'पूर्ण'],
  'Accept request': ['વિનંતી સ્વીકારો', 'अनुरोध स्वीकारें'], 'Complete request': ['વિનંતી પૂર્ણ કરો', 'अनुरोध पूरा करें'],
  'Request accepted': ['વિનંતી સ્વીકારાઈ', 'अनुरोध स्वीकारा गया'], 'Request completed': ['વિનંતી પૂર્ણ થઈ', 'अनुरोध पूरा हुआ'],
  'More tools':['વધુ સાધનો','अधिक उपकरण'], 'Fewer tools':['ઓછા સાધનો','कम उपकरण'], 'Sign out':['સાઇન આઉટ','साइन आउट'],
  'Payment & Settlement':['ચુકવણી અને પતાવટ','भुगतान और निपटान'], 'Payment Summary':['ચુકવણીનો સારાંશ','भुगतान सारांश'],
  'Confirm & Settle':['ચુકવણીની પુષ્ટિ કરો','भुगतान की पुष्टि करें'], Cash:['રોકડ','नकद'], Card:['કાર્ડ','कार्ड'],
  'Cashier-confirmed UPI':['કેશિયરે પુષ્ટિ કરેલ UPI','कैशियर द्वारा पुष्टि किया गया UPI'],
  'Confirm UPI received':['UPI મળ્યાની પુષ્ટિ કરો','UPI मिलने की पुष्टि करें'],
  Billing: ['બિલિંગ','बिलिंग'], Orders: ['ઓર્ડર','ऑर्डर'], Tables: ['ટેબલ','टेबल'], Collect: ['ચુકવણી લો','भुगतान लें'],
  'All Menu':['બધું મેનુ','पूरा मेन्यू'], Categories:['શ્રેણીઓ','श्रेणियाँ'], Menu:['મેનુ','मेन्यू'],
  'Live Orders':['ચાલુ ઓર્ડર','चालू ऑर्डर'], 'Floor & Tables':['ટેબલ વ્યવસ્થા','टेबल व्यवस्था'],
  'Billing / Menu':['બિલિંગ / મેનુ','बिलिंग / मेन्यू'], 'Bills & Invoices':['બિલ અને રસીદ','बिल और रसीद'],
  'Kitchen & KOT':['રસોડાના ઓર્ડર','रसोई के ऑर्डर'], 'Customers CRM':['ગ્રાહકો','ग्राहक'],
  'Shift & Cash':['પાળી અને રોકડ','शिफ्ट और नकद'], 'Day History':['દૈનિક ઇતિહાસ','दैनिक इतिहास'],
  'POS Reports':['વેચાણ અહેવાલ','बिक्री रिपोर्ट'], 'Inventory & Stock':['સ્ટોક','स्टॉक'], Settings:['સેટિંગ્સ','सेटिंग्स'],
  'My Tables':['મારા ટેબલ','मेरे टेबल'], 'Active Orders':['ચાલુ ઓર્ડર','चालू ऑर्डर'], 'Food Ready':['ભોજન તૈયાર','भोजन तैयार'],
  Messages:['સંદેશા','संदेश'], 'More Options':['વધુ વિકલ્પો','अधिक विकल्प'],
  ACTIVE:['ચાલુ','सक्रिय'], COOKING:['બનાવી રહ્યા છે','पक रहा है'], READY:['તૈયાર','तैयार'], SERVED:['પીરસ્યું','परोसा गया'],
  'EXPO (PASS)':['અંતિમ તપાસ','अंतिम जाँच'], Cooking:['બનાવી રહ્યા છે','पक रहा है'], Ready:['તૈયાર','तैयार'],
  'Start Cooking':['બનાવવાનું શરૂ કરો','पकाना शुरू करें'], 'All Dishes Ready':['બધી વાનગી તૈયાર','सभी व्यंजन तैयार'],
  Served:['પીરસ્યું','परोसा गया'], Undo:['પાછું ફેરવો','वापस करें'], Reprint:['ફરી છાપો','फिर प्रिंट करें'],
  'All stations':['બધાં રસોડાં','सभी रसोई'], 'Print Queue':['પ્રિન્ટ કતાર','प्रिंट कतार'], 'Held Carts':['રાખેલા ઓર્ડર','रुके हुए ऑर्डर'],
  'Guest Service Requests':['ગ્રાહકની વિનંતીઓ','ग्राहक के अनुरोध'], 'Shift & Performance Dashboard':['પાળીનો અહેવાલ','शिफ्ट रिपोर्ट'],
};
function read(): StaffLanguage {try {const value = localStorage.getItem(KEY);return value === 'gu' || value === 'hi' ? value : 'en';} catch {return 'en';}}
export function translateStaff(text: string, language: StaffLanguage): string {return language === 'en' ? text : copy[text]?.[language === 'gu' ? 0 : 1] ?? text;}
/** A dish or category name in the chosen language, as typed in Restaurant Admin; the English name when none was entered. */
export function localName(entry: { name: string; translations?: Record<string, { name: string }> }, language: StaffLanguage): string {return (language !== 'en' && entry.translations?.[language]?.name) || entry.name;}
export function useStaffLanguage() {
  const [language, setLanguage] = useState<StaffLanguage>(read);
  useEffect(() => {const update = () => setLanguage(read());window.addEventListener(EVENT,update);window.addEventListener('storage',update);return () => {window.removeEventListener(EVENT,update);window.removeEventListener('storage',update);};},[]);
  return {language, t: (text: string) => translateStaff(text,language), name: (entry: Parameters<typeof localName>[0]) => localName(entry,language), setLanguage: (value: StaffLanguage) => {try {localStorage.setItem(KEY,value);} catch {} setLanguage(value);window.dispatchEvent(new Event(EVENT));}};
}
const LANGUAGES: { value: StaffLanguage; label: string; short: string }[] = [
  { value: 'en', label: 'English', short: 'EN' },
  { value: 'gu', label: 'ગુજરાતી', short: 'ગુ' },
  { value: 'hi', label: 'हिन्दी', short: 'हि' },
];
export function StaffLanguagePicker({ variant = 'default' }: { variant?: 'default' | 'sidebar' }) {
  const {language,setLanguage} = useStaffLanguage();
  // The sidebar shows all three at once: one tap, no drop-down to open.
  if (variant === 'sidebar') return <div role="group" aria-label="Staff interface language" className="flex flex-col lg:flex-row w-full min-w-0 rounded-lg border border-jaman-border bg-white p-0.5">
    {LANGUAGES.map(l => <button key={l.value} type="button" lang={l.value} aria-pressed={language === l.value} aria-label={l.label} onClick={() => setLanguage(l.value)}
      className={`flex-1 min-w-0 h-9 rounded-md text-xs font-semibold cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-jaman-navy ${language === l.value ? 'bg-jaman-navy text-white' : 'text-slate-600 hover:bg-jaman-cream'}`}>
      <span className="hidden lg:inline">{l.label}</span><span className="lg:hidden">{l.short}</span>
    </button>)}
  </div>;
  return <label className="flex items-center gap-1 text-xs font-semibold text-jaman-navy">
    <span className="sr-only">Staff interface language</span>
    <select aria-label="Staff interface language" value={language} onChange={e => setLanguage(e.target.value as StaffLanguage)} className="min-h-11 max-w-full rounded-xl border border-jaman-border bg-white px-2">
      {LANGUAGES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
    </select>
  </label>;
}
