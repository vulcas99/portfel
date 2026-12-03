# Domowy Portfel – Etapy 1 i 2

Prywatna aplikacja do finansów rodzinnych (PWA: React + TypeScript + Vite).
Działa w przeglądarce na iPhonie, MacBooku i Windowsie, a po dodaniu do ekranu głównego – jak zwykła aplikacja.

## Co jest w Etapie 1
- Rachunki (konta, gotówka, waluty), saldo początkowe, uzgadnianie salda z bankiem (korekta techniczna, nie przychód/wydatek)
- Operacje: dodawanie, edycja, wyszukiwanie, filtry, podział na kategorie, kosz z przywracaniem
- Transfery własne (nie zmieniają przychodów ani wydatków), prowizje, transfery między walutami
- Import CSV (PKO BP, mBank, ING, Revolut i podobne): wykrywanie kolumn, polskie daty i kwoty, Windows-1250, zapamiętywanie formatu,
  podgląd, duplikaty (pewne i podejrzane), automatyczne łączenie transferów, historia i cofanie importu
- Kategorie, podkategorie, reguły z priorytetami
- Pulpit i raporty (kategorie, miesiące, sklepy, największe wydatki, salda), eksport CSV, wydruk do PDF
- Kopia zapasowa JSON z kontrolą spójności, odtwarzanie, historia zmian, blokada PIN

## Etap 2: synchronizacja (darmowy serwer Supabase)
- Dwa osobne logowania (e-mail + hasło), jeden wspólny Portfel, kod zaproszenia dla drugiej osoby (limit 2 osób)
- Dane zapisują się zawsze lokalnie; zmiany synchronizują się same, a bez internetu czekają w kolejce
- Konflikty: zmiany różnych pól tej samej operacji łączą się; to samo pole – wygrywa nowsza zmiana, ślad w Historii zmian
- Serwer: `supabase/schema.sql` (tabele, zabezpieczenia RLS, funkcje). Wklej go raz w Supabase → SQL Editor → Run
- W aplikacji: Więcej → Synchronizacja (adres projektu + klucz publiczny, logowanie, utworzenie/dołączenie do Portfela)
- Do aplikacji wpisujesz wyłącznie klucz PUBLICZNY (anon/publishable). Klucza „secret/service_role” nie używaj nigdzie w aplikacji
- Dane na serwerze nie są szyfrowane end-to-end; dostęp chroni logowanie i reguły RLS
- Testy: `npm test` (silnik synchronizacji sprawdzany na dwóch symulowanych urządzeniach); SQL sprawdzony na Postgres 16

## Wersja 0.6
- Ukrywanie sald (ikona oka na pulpicie) i opcja „Zawsze zaczynaj z ukrytymi saldami” w Ustawieniach – tylko na urządzeniu, bez synchronizacji.
- Edycja transferu z wyborem rachunku źródłowego i docelowego (także dla transferu z jedną stroną).
- Import: wybór rachunku drugiej strony dla przelewów na cele.
- Lista operacji: zaznaczanie wielu (kategoria, na transfer, transfer → wydatek/przychód, do kosza) i szybkie filtry.
- Pulpit: pole szukania operacji; salda kont klikalne.

## Zamiana typu operacji
- W edycji operacji: „Zamień na transfer” (połączenie z operacją na drugim rachunku albo utworzenie drugiej strony, także w innej walucie) oraz „Zamień na wydatek / przychód” dla transferu.

## Import z Excela (XLSX)
- Eksport z innej aplikacji finansowej: arkusze „Wydatki”, „Dochody” (data, kategoria, konto, kwota w walucie konta, etykietki, komentarz) i „Przelewy” (konto wychodzące → przychodzące, także między walutami).
- Ekran przyporządkowania kont i kategorii (istniejące albo nowe), konto „zewnętrzne” (np. „Inne”), podsumowanie, wykrywanie duplikatów, cofanie importu.

## Import z PDF
- Wyciągi PDF z tabelą operacji (nie skany) czytane lokalnie na urządzeniu (pdf.js); kontrola sald, jeśli wyciąg je ma
- Przelewy własne: łączenie po numerze rachunku i kwocie, wpłaty/wypłaty z celów, ręczne oznaczenie „To przelew na moje konto”

## Czego jeszcze nie ma
- Budżety i limity (Etap 2/3), skanowanie paragonów (Etap 3)
- Synchronizacja w tle na iPhonie (działa, gdy aplikacja jest otwarta)

## Uruchomienie lokalnie
    npm install
    npm run dev        # tryb deweloperski
    npm test           # testy logiki
    npm run build      # wersja produkcyjna w folderze dist/

## Wdrożenie (potrzebny HTTPS, żeby zainstalować na iPhonie)
Najprościej: wejdź na https://app.netlify.com/drop i przeciągnij folder `dist/` (albo rozpakowany plik
domowy-portfel-aplikacja.zip). Dostaniesz adres https://…netlify.app.
Alternatywy: Cloudflare Pages, GitHub Pages, Vercel – wystarczy wgrać zawartość `dist/`.

## Instalacja na iPhonie
Safari → otwórz adres aplikacji → Udostępnij → „Do ekranu początkowego”.
Uruchamiaj aplikację z ikony (dane instalowanej aplikacji są oddzielone od danych karty Safari!).
Zanim zaczniesz wprowadzać dane, zdecyduj, z czego korzystasz: z ikony czy z karty Safari.

## Uwagi o bezpieczeństwie
- Dane nie opuszczają urządzenia. Import plików jest przetwarzany lokalnie.
- PIN to blokada ekranu, nie szyfrowanie bazy. Chroni też blokada telefonu/komputera.
- Rób regularnie kopię zapasową – usunięcie danych strony w ustawieniach przeglądarki kasuje bazę.

## Wersja 0.7
- Historia zmian: dotknięcie wpisu otw… operację do ponownej edycji (kosz / rachunek / brak – komunikat).
- Pulpit: kafelki Przychody / Wydatki / Bilans i wycinki wykresu kołowego otwierają przefiltrowaną listę operacji.
- Szybkie dodawanie: „Zapisz i dodaj kolejną”, ostatnio używane kategorie jako przyciski, klawiatura numeryczna dla kwoty.
- Podpowiedź kategorii z historii operacji (gdy żadna reguła nie pasuje).

## Wersja 0.7.1
- Naprawa błędu synchronizacji „Rekord jest za duży”: identyfikatory zapamiętanych decyzji o duplikatach (import) przekraczały 100 znaków. Są skracane, a istniejące migrują się automatycznie przy pierwszym uruchomieniu.

## Wersja 0.8
- Operacje: przy filtrze „Miesiąc” można wybrać dowolny miesiąc (strzałki lub kalendarz).
- Rachunki: tabela salda na koniec każdego miesiąca (z miesięczną zmianą); etykiety z pełnym rokiem („maj 2026”) i datą w dymku wykresu; bieżący miesiąc liczony do dziś.
- Raporty: te same poprawki wykresu salda kont.

## Wersja 0.9
- Pulpit, Raporty i Operacje: przy okresie „Miesiąc” strzałki oraz lista rozwijana z miesiącami (działa tak samo na telefonie i komputerze) – bez cofania się miesiąc po miesiącu.

## Wersja 0.10
- Pulpit: na wierzchu konta Erste, Alior, gotówka i biuro rachunkowe (dopasowanie po nazwie), pozostałe pod „Pokaż pozostałe konta”; łączne saldo na dole ramki; wykres kategorii nad kafelkami Przychody/Wydatki/Bilans.
- Nowy wykres kategorii (pierścień z sumą w środku + ranking z paskami i procentami), także w szczegółach konta z wyborem okresu i miesiąca.
- Kategorie: ponad 60 ikon (m.in. bieganie 🏃) i 30 kolorów; kolory na wykresie się nie powtarzają.
- Ręczne dodawanie: ostrzeżenie o możliwym duplikacie (ta sama kwota na koncie ±1 dzień); „Cofnij” po dodaniu i po edycji operacji.
- Raporty: eksport do Excela (.xlsx: podsumowanie, kategorie, operacje); PDF – przycisk drukowania.

## Skarbonki (v0.11)
Rachunek może mieć skarbonki (podkonta, np. cele pod Erste). Środki leżą na skarbonce, nie na saldzie rachunku nadrzędnego. Wpłata to transfer rachunek → skarbonka, więc suma wszystkich kont się nie zmienia i nie jest to wydatek.
Utworzenie: Rachunki → Dodaj → „Skarbonka pod rachunkiem” (+ opcjonalna kwota celu). Istniejący rachunek można edytować i przypisać pod rachunek nadrzędny.
