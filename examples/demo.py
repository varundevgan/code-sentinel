def clamp(value, low, high):
    """Keep value inside the inclusive range.

    >>> clamp(5, 0, 10)
    5
    >>> clamp(-2, 0, 10)
    0
    """
    return min(high, max(low, value))


def nested(value):
    if value:
        if value:
            if value:
                if value:
                    if value:
                        return value
    return None
