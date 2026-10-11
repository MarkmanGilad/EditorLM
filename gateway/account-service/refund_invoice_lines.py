"""Closed administrator preview for line-specific refund entitlement effects."""
import re
from html import escape
from credit_values import credit_units


def validate_invoice_lines(value,mode):
    if 'invoice_lines' not in value:return False
    rows=value['invoice_lines']
    if not isinstance(rows,list) or not 1<=len(rows)<=100:raise ValueError()
    ids=[];base=[];changed=False
    for row in rows:
        if not isinstance(row,dict) or set(row)!={'line_id','kind','amount_minor','previous_refund_minor','refund_minor','disposition'}:
            raise ValueError()
        if not isinstance(row['line_id'],str) or not re.fullmatch(r'txnitm_[a-z0-9]{26}',row['line_id']):raise ValueError()
        if row['kind'] not in ('base','capability','compute','storage'):raise ValueError()
        amount,previous,current=(credit_units(row[key]) for key in ('amount_minor','previous_refund_minor','refund_minor'))
        if current>amount:raise ValueError()
        expected='existing_rights_unchanged' if current==0 else ('retained_partial_payment' if current<amount else 'withdrawn_full_payment')
        if row['disposition']!=expected:raise ValueError()
        if mode=='refund' and current<previous:raise ValueError()
        if mode=='reversal' and current>previous:raise ValueError()
        changed=changed or current!=previous
        if row['kind']=='base':base.append((amount,previous,current))
        ids.append(row['line_id'])
    if ids!=sorted(set(ids)):raise ValueError()
    if len(rows)==1:
        if base:raise ValueError()
        amount,previous,current=(credit_units(rows[0][key]) for key in ('amount_minor','previous_refund_minor','refund_minor'))
    else:
        if len(base)!=1:raise ValueError()
        amount,previous,current=base[0]
    if amount!=credit_units(value['denominator_minor']):raise ValueError()
    delta={'refund':lambda:credit_units(value['refund_minor']),
           'reversal':lambda:-credit_units(value['reversal_minor']),
           'correction':lambda:credit_units(value['net_refund_minor'])-credit_units(value['previous_refund_minor'])}[mode]()
    if current-previous!=delta or (mode=='reversal' and not changed):raise ValueError()
    return True


def invoice_lines_html(context,value):
    from site_layout import text
    rows=value.get('invoice_lines')
    if rows is None:return ''
    def money(amount):
        whole,cents=divmod(int(amount),100)
        return f'USD {whole:,}.{cents:02d}'
    kinds={'base':('Base subscription','מנוי בסיס'),'capability':('Capability add-on','חבילת הרחבה'),
           'compute':('Compute add-on','תוספת מחשוב'),'storage':('Storage add-on','תוספת אחסון')}
    body='<h3>'+text(context,'Refund effect by invoice item','השפעת ההחזר לפי פריט בחשבונית')+'</h3><table><thead><tr>'
    for en,he in [('Item','פריט'),('Paid amount','סכום ששולם'),('Previous net refund','החזר נטו קודם'),('New net refund','החזר נטו חדש'),('Service rights','זכאות לשירות')]:
        body+='<th>'+text(context,en,he)+'</th>'
    body+='</tr></thead><tbody>'
    for row in rows:
        withdrawn=row['disposition']=='withdrawn_full_payment'
        body+='<tr><td>'+text(context,*kinds[row['kind']])+'<br><span dir="ltr">'+escape(row['line_id'])+'</span></td>'
        body+=''.join('<td>'+money(row[key])+'</td>' for key in ('amount_minor','previous_refund_minor','refund_minor'))
        label=('Withdrawn for this paid period','מבוטלת לתקופה ששולמה') if withdrawn else ('Subject to the remaining access conditions','בכפוף לשאר תנאי הגישה')
        body+='<td>'+text(context,*label)+'</td></tr>'
    return body+'</tbody></table><p>'+text(context,
        'Add-ons grant no credits. Refunding an add-on does not remove base credits. This records the local effect of verified provider money; it sends no refund request.',
        'תוספות אינן מעניקות קרדיטים. החזר על תוספת אינו גורע קרדיטי בסיס. זו התאמת ההשפעה המקומית של כסף שאומת אצל הספק; לא נשלחת בקשת החזר.')+'</p>'
