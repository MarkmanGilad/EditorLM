"""Bounded complete Coder offset lists shared by entry and closure readers."""
from copy import deepcopy

PAGE_SIZE=100
MAX_ITEMS=4096


def complete_list(call,kind,*,require,identifier):
    require(kind in {'users','workspaces'})
    result={};count=None;offset=0
    for _ in range((MAX_ITEMS+PAGE_SIZE-1)//PAGE_SIZE):
        page=call('GET','/'+kind+'?limit='+str(PAGE_SIZE)+'&offset='+str(offset))
        require(isinstance(page,dict) and type(page.get('count')) is int
            and 0<=page['count']<=MAX_ITEMS and isinstance(page.get(kind),list)
            and len(page[kind])<=PAGE_SIZE)
        if count is None:count=page['count']
        require(page['count']==count and offset+len(page[kind])<=count)
        for item in page[kind]:
            require(isinstance(item,dict))
            key=identifier(item.get('id'))
            require(key not in result)
            result[key]=deepcopy(item)
        offset+=len(page[kind])
        if offset==count:return result
        # A short page with a larger count can omit unreadable workspaces;
        # never skip that discrepancy or interpret it as absence.
        require(len(page[kind])==PAGE_SIZE)
    require(False)
